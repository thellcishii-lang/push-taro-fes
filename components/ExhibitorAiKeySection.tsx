'use client';

// components/ExhibitorAiKeySection.tsx
// 出店者の「自分専用AIキー」の発行・失効エリア（初詣ベース移植 E3）。
// 発行した時だけ連携URLを一度だけ表示する（キー平文は画面に
// 出さない）。連携URLはコピーして自分の AI に渡すだけで、そのURL
// 自体が API ベースURLになる（DX-taro形。本文は最初に開いてから
// 30分以内なら何度でも開け、ベースURL接続は失効まで使える）。
// コピーしたら表示は消える（接続メッセージの予備表示は出さない）。
// キーの権限は自分のレコードだけ（lib/exhibitor-ai-key.ts）。
// 固定文は lib/ui-text.ts の REDEEM_TEXT（本人の言語で出す）。
import { useCallback, useEffect, useState } from 'react';
import type { Locale } from '@/lib/i18n';
import { redeemAiText } from '@/lib/redeem-ai-text';
import { buildAiConnectUrl } from '@/lib/ai-connect-url';
import { resolveAppOrigin } from '@/lib/app-origin';

type CallApi = (path: string, init?: RequestInit) => Promise<unknown>;

interface AiKeyItem {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

const ACCENT = '#6D28D9';

const inputStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '11px 12px',
  marginTop: 6,
  border: '1px solid #cbd5e1',
  borderRadius: 10,
  fontSize: 15,
  backgroundColor: '#ffffff',
  boxSizing: 'border-box',
};

function formatDateTime(value: string | null, locale: Locale): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(locale, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ExhibitorAiKeySection({
  eventId,
  locale,
  callApi,
}: {
  eventId: string;
  locale: Locale;
  callApi: CallApi;
}) {
  const [keys, setKeys] = useState<AiKeyItem[] | null>(null);
  const [label, setLabel] = useState('');
  const [issuedToken, setIssuedToken] = useState('');
  const [urlCopied, setUrlCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // 「一つのURL」接続形（DX-taro形）: 発行直後に連携URLを1つ出し、
  // 本人はこれをコピーして自分の AI に渡すだけ。そのURL自体が
  // API ベースURLで、URL 内はキーとは別のトークン。公開 origin で
  // 組み立てる（内部ホストで開いていても接続できるURLを出す）。
  // コピーしたら表示は消える。
  const connectUrl = issuedToken
    ? buildAiConnectUrl({ origin: resolveAppOrigin(), token: issuedToken })
    : '';

  const handleCopied = () => {
    setIssuedToken('');
    setUrlCopied(true);
  };

  const handleCopyConnectUrl = async () => {
    if (!connectUrl) return;
    try {
      await navigator.clipboard.writeText(connectUrl);
      handleCopied();
    } catch {
      // コピーできない環境では表示から手動でコピーしてもらう
      // （手動コピーでも onCopy で表示が消える）。
    }
  };

  const load = useCallback(async () => {
    try {
      const data = (await callApi(
        `/api/events/${eventId}/exhibitor-ai-keys`,
      )) as { keys?: AiKeyItem[] };
      setKeys(Array.isArray(data.keys) ? data.keys : []);
    } catch {
      setKeys(null);
      setError(redeemAiText(locale, 'aiKeyLoadFailed'));
    }
  }, [callApi, eventId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleIssue = async () => {
    setBusy(true);
    setError('');
    setIssuedToken('');
    setUrlCopied(false);
    try {
      const data = (await callApi(
        `/api/events/${eventId}/exhibitor-ai-keys`,
        {
          method: 'POST',
          body: JSON.stringify({ label: label.trim() || undefined }),
        },
      )) as { connectToken?: string };
      if (typeof data.connectToken === 'string' && data.connectToken) {
        setIssuedToken(data.connectToken);
      }
      setLabel('');
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : redeemAiText(locale, 'aiKeyIssueFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (keyId: string) => {
    setBusy(true);
    setError('');
    try {
      await callApi(`/api/events/${eventId}/exhibitor-ai-keys/${keyId}`, {
        method: 'DELETE',
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 4 }}>
      <p style={{ fontSize: 13, color: '#475569', lineHeight: 1.7, margin: 0 }}>
        {redeemAiText(locale, 'aiKeySectionNote')}
      </p>

      <label
        style={{ display: 'block', fontSize: 13, fontWeight: 600, marginTop: 14 }}
      >
        {redeemAiText(locale, 'aiKeyLabelLabel')}
        <input
          style={inputStyle}
          value={label}
          maxLength={40}
          placeholder={redeemAiText(locale, 'aiKeyLabelPlaceholder')}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <button
        type="button"
        onClick={() => void handleIssue()}
        disabled={busy}
        style={{
          display: 'block',
          width: '100%',
          marginTop: 12,
          padding: '13px',
          border: 'none',
          borderRadius: 12,
          backgroundColor: ACCENT,
          color: '#ffffff',
          fontWeight: 700,
          fontSize: 15,
          cursor: 'pointer',
          opacity: busy ? 0.6 : 1,
        }}
      >
        {redeemAiText(locale, 'aiKeyIssueButton')}
      </button>

      {issuedToken && connectUrl && (
        <div style={{ marginTop: 14 }}>
          <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>
            {redeemAiText(locale, 'aiKeyConnectUrlLabel')}
          </p>
          <p
            style={{
              fontSize: 12.5,
              color: '#b45309',
              lineHeight: 1.7,
              margin: '6px 0 0',
            }}
          >
            {redeemAiText(locale, 'aiKeyConnectUrlNote')}
          </p>
          <code
            onCopy={handleCopied}
            style={{
              display: 'block',
              fontSize: 13,
              wordBreak: 'break-all',
              backgroundColor: '#fffbeb',
              border: '1px solid #e2e8f0',
              borderRadius: 10,
              padding: '10px 12px',
              marginTop: 8,
            }}
          >
            {connectUrl}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyConnectUrl()}
            style={{
              display: 'block',
              width: '100%',
              marginTop: 10,
              padding: '14px',
              border: 'none',
              borderRadius: 12,
              backgroundColor: ACCENT,
              color: '#ffffff',
              fontWeight: 700,
              fontSize: 16,
              cursor: 'pointer',
            }}
          >
            {redeemAiText(locale, 'aiKeyCopyConnectUrlButton')}
          </button>
        </div>
      )}
      {urlCopied && !issuedToken && (
        <p style={{ fontSize: 13, color: '#166534', marginTop: 14 }}>
          {redeemAiText(locale, 'aiKeyConnectUrlCopiedNote')}
        </p>
      )}

      {error && (
        <p style={{ fontSize: 13, color: '#b91c1c', marginTop: 10 }}>{error}</p>
      )}

      <div style={{ marginTop: 16 }}>
        {keys === null ? null : keys.length === 0 ? (
          <p style={{ fontSize: 13, color: '#64748b', margin: 0 }}>
            {redeemAiText(locale, 'aiKeyListEmpty')}
          </p>
        ) : (
          keys.map((key) => (
            <div
              key={key.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 12px',
                marginTop: 8,
                border: '1px solid #e2e8f0',
                borderRadius: 12,
                backgroundColor: '#ffffff',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ fontSize: 13.5, fontWeight: 700, margin: 0 }}>
                  {key.label || redeemAiText(locale, 'aiKeyUntitledLabel')}
                </p>
                <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 0' }}>
                  {formatDateTime(key.createdAt, locale)}
                  {key.lastUsedAt
                    ? ` · ${redeemAiText(locale, 'aiKeyLastUsedLabel')}: ${formatDateTime(key.lastUsedAt, locale)}`
                    : ''}
                </p>
              </div>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: 999,
                  backgroundColor: key.revoked ? '#e2e8f0' : '#dcfce7',
                  color: key.revoked ? '#475569' : '#166534',
                  flexShrink: 0,
                }}
              >
                {redeemAiText(
                  locale,
                  key.revoked ? 'aiKeyRevokedLabel' : 'aiKeyActiveLabel',
                )}
              </span>
              {!key.revoked && (
                <button
                  type="button"
                  onClick={() => void handleRevoke(key.id)}
                  disabled={busy}
                  style={{
                    padding: '7px 12px',
                    fontSize: 12.5,
                    fontWeight: 700,
                    borderRadius: 10,
                    border: '1px solid #fca5a5',
                    backgroundColor: '#ffffff',
                    color: '#b91c1c',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  {redeemAiText(locale, 'aiKeyRevokeButton')}
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
