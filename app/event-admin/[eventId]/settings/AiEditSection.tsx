'use client';

// app/event-admin/[eventId]/settings/AiEditSection.tsx
// 「AI連携」画面（/event-admin/[eventId]/ai）のAI編集エリア。
// 以前は⑤設定の中の1セクションだったが、初詣と同形に専用画面へ移した。
// 主催者が AI編集キーを発行・失効し、接続ガイドの URL を確認し、
// AI が行った編集の履歴を見るための画面部品。
// キーの平文は発行直後だけ、接続URL（主）と接続メッセージ（予備）
// として表示する（再表示はできない）。接続URLはコピーして自分の AI
// に渡すだけで、説明・ベースURL・キーが URL の中に入っている。
import { useCallback, useEffect, useState } from 'react';
import type { Locale } from '@/lib/i18n';
import { adminText } from '@/lib/ui-text';
import {
  ADMIN_CARD_BORDER,
  ADMIN_CARD_SHADOW,
  ButtonSpinner,
  adminButtonContentStyle,
  adminErrorTextStyle,
} from '@/components/AdminBrand';
import { buildAiEditConnectionMessage } from '@/lib/event-ai-edit-guide';
import { buildAiConnectUrl } from '@/lib/ai-connect-url';

const VIOLET = '#6D28D9';

const cardStyle: React.CSSProperties = {
  backgroundColor: '#ffffff',
  border: `1px solid ${ADMIN_CARD_BORDER}`,
  borderRadius: 18,
  boxShadow: ADMIN_CARD_SHADOW,
};

const inputStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '11px 12px',
  marginTop: 6,
  border: '1px solid #D9D4EC',
  borderRadius: 12,
  fontSize: 14,
  backgroundColor: '#ffffff',
  boxSizing: 'border-box',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 13,
  fontWeight: 600,
  marginBottom: 12,
};

const primaryButtonStyle: React.CSSProperties = {
  padding: '12px 22px',
  fontWeight: 700,
  fontSize: 15,
  backgroundColor: VIOLET,
  color: '#ffffff',
  border: 'none',
  borderRadius: 12,
  cursor: 'pointer',
  boxShadow: '0 4px 12px rgba(109, 40, 217, 0.25)',
};

const smallButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  fontSize: 12.5,
  fontWeight: 700,
  borderRadius: 10,
  border: '1px solid #cbd5e1',
  backgroundColor: '#ffffff',
  cursor: 'pointer',
};

const dangerButtonStyle: React.CSSProperties = {
  ...smallButtonStyle,
  border: '1px solid #fca5a5',
  color: '#b91c1c',
};

const badgeStyle = (active: boolean): React.CSSProperties => ({
  fontSize: 11,
  fontWeight: 700,
  padding: '3px 9px',
  borderRadius: 999,
  backgroundColor: active ? '#dcfce7' : '#e2e8f0',
  color: active ? '#166534' : '#475569',
});

interface AiEditKeyItem {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

interface AiEditLogItem {
  id: string;
  keyId: string;
  keyLabel: string;
  action: string;
  target: string;
  summary: string;
  at: string | null;
}

type CallApi = (
  path: string,
  init?: RequestInit,
) => Promise<Record<string, unknown>>;

function formatDateTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ja-JP');
}

export function AiEditSection({
  eventId,
  locale,
  callApi,
}: {
  eventId: string;
  locale: Locale;
  callApi: CallApi;
}) {
  const [keys, setKeys] = useState<AiEditKeyItem[]>([]);
  const [logs, setLogs] = useState<AiEditLogItem[]>([]);
  const [label, setLabel] = useState('');
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [urlCopied, setUrlCopied] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const guideUrl = `${origin}/ai-edit-guide`;

  const loadAll = useCallback(async () => {
    try {
      const [keysData, logsData] = await Promise.all([
        callApi(`/api/events/${eventId}/ai-edit-keys`).catch(() => ({
          keys: [],
        })),
        callApi(`/api/events/${eventId}/ai-edit-logs`).catch(() => ({
          logs: [],
        })),
      ]);
      setKeys((keysData.keys as AiEditKeyItem[]) ?? []);
      setLogs((logsData.logs as AiEditLogItem[]) ?? []);
    } catch {
      // 一覧の取得失敗はセクションを空のままにする（設定ページ本体は止めない）
    }
  }, [callApi, eventId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleIssue = async () => {
    setBusy(true);
    setErrorMessage('');
    try {
      const data = await callApi(`/api/events/${eventId}/ai-edit-keys`, {
        method: 'POST',
        body: JSON.stringify({ label }),
      });
      setIssuedKey(typeof data.key === 'string' ? data.key : null);
      setCopied(false);
      setUrlCopied(false);
      setLabel('');
      void loadAll();
    } catch {
      setErrorMessage(adminText(locale, 'aiEditActionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (key: AiEditKeyItem) => {
    if (!window.confirm(adminText(locale, 'aiEditConfirmRevoke'))) return;
    setBusy(true);
    setErrorMessage('');
    try {
      await callApi(`/api/events/${eventId}/ai-edit-keys/${key.id}`, {
        method: 'DELETE',
      });
      void loadAll();
    } catch {
      setErrorMessage(adminText(locale, 'aiEditActionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const connectionMessage = buildAiEditConnectionMessage({
    origin,
    eventId,
    key: issuedKey,
  });

  // 「一つのURL」接続形（2026-12-24）: 発行直後に接続URLを1つ出し、
  // 主催者はこれをコピーして自分の AI に渡すだけ。説明・ベースURL・
  // キーはURLの中に入っている。URL自体がキーそのもの。
  const connectUrl =
    issuedKey && origin
      ? buildAiConnectUrl({ origin, key: issuedKey })
      : null;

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

  const handleCopyMessage = async () => {
    try {
      await navigator.clipboard.writeText(connectionMessage);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // コピーできない環境では表示から手動でコピーしてもらう
    }
  };

  return (
    <div style={{ ...cardStyle, marginTop: 12, padding: 24 }}>
      <p style={{ fontSize: 12.5, color: '#64748b', marginTop: 0 }}>
        {adminText(locale, 'aiSettingsNote')}
      </p>

      <div style={{ marginBottom: 16 }}>
        <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>
          {adminText(locale, 'aiEditGuideLabel')}
        </span>
        <a
          href={guideUrl}
          target="_blank"
          rel="noreferrer"
          style={{
            fontSize: 13.5,
            fontWeight: 600,
            color: VIOLET,
            wordBreak: 'break-all',
          }}
        >
          {guideUrl}
        </a>
      </div>

      <label style={labelStyle}>
        {adminText(locale, 'aiEditLabelLabel')}
        <input
          style={inputStyle}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={adminText(locale, 'aiEditLabelPlaceholder')}
        />
      </label>
      <button
        onClick={() => void handleIssue()}
        disabled={busy}
        style={primaryButtonStyle}
      >
        <span style={adminButtonContentStyle}>
          {busy && <ButtonSpinner />}
          {adminText(locale, 'aiEditIssueButton')}
        </span>
      </button>
      {errorMessage && <p style={adminErrorTextStyle}>{errorMessage}</p>}

      {issuedKey && (
        <div
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 12,
            backgroundColor: '#fffbeb',
            border: '1px solid #fde68a',
          }}
        >
          <p style={{ fontSize: 12.5, color: '#92400e', marginTop: 0 }}>
            {adminText(locale, 'aiEditIssuedNote')}
          </p>
          {connectUrl && (
            <div style={{ marginBottom: 18 }}>
              <span style={{ display: 'block', fontSize: 14, fontWeight: 700 }}>
                {adminText(locale, 'aiEditConnectUrlLabel')}
              </span>
              <p
                style={{
                  fontSize: 12.5,
                  color: '#92400e',
                  lineHeight: 1.7,
                  margin: '6px 0 0',
                }}
              >
                {adminText(locale, 'aiEditConnectUrlNote')}
              </p>
              <code
                style={{
                  display: 'block',
                  fontSize: 13,
                  wordBreak: 'break-all',
                  backgroundColor: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginTop: 8,
                }}
              >
                {connectUrl}
              </code>
              <button
                onClick={() => void handleCopyConnectUrl()}
                style={{
                  ...primaryButtonStyle,
                  display: 'block',
                  width: '100%',
                  marginTop: 10,
                  padding: '14px 22px',
                  fontSize: 16,
                }}
              >
                {urlCopied
                  ? adminText(locale, 'aiEditCopied')
                  : adminText(locale, 'aiEditCopyConnectUrlButton')}
              </button>
            </div>
          )}
          <span
            style={{
              display: 'block',
              fontSize: 13,
              fontWeight: 700,
              marginBottom: 8,
            }}
          >
            {adminText(locale, 'aiEditConnectionMessageLabel')}
          </span>
          <pre
            style={{
              display: 'block',
              fontSize: 12.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              backgroundColor: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              padding: '10px 12px',
              margin: 0,
            }}
          >
            {connectionMessage}
          </pre>
          <button
            onClick={() => void handleCopyMessage()}
            style={{ ...smallButtonStyle, marginTop: 10 }}
          >
            {copied
              ? adminText(locale, 'aiEditCopied')
              : adminText(locale, 'aiEditCopyButton')}
          </button>
        </div>
      )}

      <div style={{ marginTop: 24 }}>
        {keys.length === 0 ? (
          <p style={{ fontSize: 13, color: '#64748b' }}>
            {adminText(locale, 'aiEditKeysEmpty')}
          </p>
        ) : (
          keys.map((key) => (
            <div
              key={key.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                padding: '10px 0',
                borderTop: '1px solid #e2e8f0',
              }}
            >
              <div style={{ fontSize: 13 }}>
                <span style={{ fontWeight: 700 }}>{key.label || 'AI'}</span>{' '}
                <span style={badgeStyle(!key.revoked)}>
                  {key.revoked
                    ? adminText(locale, 'aiEditRevokedBadge')
                    : adminText(locale, 'aiEditActiveBadge')}
                </span>
                <div style={{ color: '#64748b', marginTop: 3 }}>
                  {formatDateTime(key.createdAt)}
                  {' ／ '}
                  {adminText(locale, 'aiEditLastUsedLabel')}：
                  {key.lastUsedAt
                    ? formatDateTime(key.lastUsedAt)
                    : adminText(locale, 'aiEditNeverUsed')}
                </div>
              </div>
              {!key.revoked && (
                <button
                  onClick={() => void handleRevoke(key)}
                  disabled={busy}
                  style={dangerButtonStyle}
                >
                  {adminText(locale, 'aiEditRevokeButton')}
                </button>
              )}
            </div>
          ))
        )}
      </div>

      <h3
        style={{ fontSize: 14, fontWeight: 800, marginTop: 28, marginBottom: 6 }}
      >
        {adminText(locale, 'aiEditLogsTitle')}
      </h3>
      {logs.length === 0 ? (
        <p style={{ fontSize: 13, color: '#64748b' }}>
          {adminText(locale, 'aiEditLogsEmpty')}
        </p>
      ) : (
        logs.map((log) => (
          <div
            key={log.id}
            style={{
              padding: '8px 0',
              borderTop: '1px solid #e2e8f0',
              fontSize: 13,
            }}
          >
            <div style={{ color: '#64748b', fontSize: 12 }}>
              {formatDateTime(log.at)}
              {log.keyLabel ? ` ／ ${log.keyLabel}` : ''}
            </div>
            <div>{log.summary}</div>
          </div>
        ))
      )}
    </div>
  );
}
