'use client';

// components/ExhibitorAiKeySection.tsx
// 出店者の「自分専用AIキー」の発行・失効エリア（初詣ベース移植 E3）。
// 発行した時だけ、接続URL（主）と接続メッセージ（予備）を一度だけ
// 表示する。接続URLはコピーして自分の AI に渡すだけで、説明・
// 接続先・キーが URL の中に入っている。
// キーの権限は自分のレコードだけ（lib/exhibitor-ai-key.ts）。
// 固定文は lib/ui-text.ts の REDEEM_TEXT（本人の言語で出す）。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Locale } from '@/lib/i18n';
import { redeemAiText } from '@/lib/redeem-ai-text';
import { buildExhibitorAiConnectionMessage } from '@/lib/exhibitor-ai-guide';
import { buildAiConnectUrl } from '@/lib/ai-connect-url';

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
  const [issuedMessage, setIssuedMessage] = useState('');
  const [issuedKey, setIssuedKey] = useState('');
  const [urlCopied, setUrlCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const messageRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // 接続メッセージ全文を1タップでコピーする。Clipboard APIが使えない
  // 古いブラウザでは、textareaを選択して execCommand にフォールバックする。
  const handleCopyAll = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(issuedMessage);
      ok = true;
    } catch {
      const el = messageRef.current;
      if (el) {
        el.focus();
        el.select();
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
      }
    }
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    }
  };

  // 「一つのURL」接続形（2026-12-24）: 発行直後に接続URLを1つ出し、
  // 本人はこれをコピーして自分の AI に渡すだけ。説明・接続先・キーは
  // URLの中に入っている。URL自体がキーそのもの。
  const connectUrl = issuedKey
    ? buildAiConnectUrl({ origin: window.location.origin, key: issuedKey })
    : '';

  const handleCopyConnectUrl = async () => {
    if (!connectUrl) return;
    try {
      await navigator.clipboard.writeText(connectUrl);
      setUrlCopied(true);
      window.setTimeout(() => setUrlCopied(false), 2000);
    } catch {
      // コピーできない環境では表示から手動でコピーしてもらう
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
    setIssuedMessage('');
    setIssuedKey('');
    setCopied(false);
    setUrlCopied(false);
    try {
      const data = (await callApi(
        `/api/events/${eventId}/exhibitor-ai-keys`,
        {
          method: 'POST',
          body: JSON.stringify({ label: label.trim() || undefined }),
        },
      )) as { key?: string };
      if (typeof data.key === 'string' && data.key) {
        setIssuedKey(data.key);
        setIssuedMessage(
          buildExhibitorAiConnectionMessage({
            origin: window.location.origin,
            key: data.key,
          }),
        );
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

      {issuedMessage && (
        <div style={{ marginTop: 14 }}>
          <p style={{ fontSize: 12.5, color: '#b45309', margin: 0 }}>
            {redeemAiText(locale, 'aiKeyIssuedNote')}
          </p>
          {connectUrl && (
            <div style={{ marginTop: 14, marginBottom: 18 }}>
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
                  backgroundColor: urlCopied ? '#dcfce7' : ACCENT,
                  color: urlCopied ? '#166534' : '#ffffff',
                  fontWeight: 700,
                  fontSize: 16,
                  cursor: 'pointer',
                }}
              >
                {redeemAiText(
                  locale,
                  urlCopied ? 'aiKeyCopiedLabel' : 'aiKeyCopyConnectUrlButton',
                )}
              </button>
            </div>
          )}
          <p style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>
            {redeemAiText(locale, 'aiKeyConnectionLabel')}
          </p>
          <textarea
            ref={messageRef}
            readOnly
            value={issuedMessage}
            rows={10}
            style={{
              ...inputStyle,
              fontSize: 13,
              lineHeight: 1.6,
              backgroundColor: '#fffbeb',
            }}
            onFocus={(e) => e.target.select()}
          />
          <button
            type="button"
            onClick={() => void handleCopyAll()}
            style={{
              display: 'block',
              width: '100%',
              marginTop: 10,
              padding: '12px',
              border: `1px solid ${ACCENT}`,
              borderRadius: 12,
              backgroundColor: copied ? '#dcfce7' : '#ffffff',
              color: copied ? '#166534' : ACCENT,
              fontWeight: 700,
              fontSize: 14.5,
              cursor: 'pointer',
            }}
          >
            {redeemAiText(
              locale,
              copied ? 'aiKeyCopiedLabel' : 'aiKeyCopyAllButton',
            )}
          </button>
        </div>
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
