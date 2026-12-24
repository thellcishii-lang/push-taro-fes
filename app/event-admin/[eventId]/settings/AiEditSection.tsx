'use client';

// app/event-admin/[eventId]/settings/AiEditSection.tsx
// 「AI連携」画面（/event-admin/[eventId]/ai）のAI編集エリア。
// 以前は⑤設定の中の1セクションだったが、初詣と同形に専用画面へ移した。
// 主催者が AI編集キーを発行・失効し、接続ガイドの URL を確認し、
// AI が行った編集の履歴を見るための画面部品。
// 発行直後だけ、1回限り・24時間期限の連携URLと、実キー入りの
// 接続メッセージを表示する（再表示はできない）。
// 連携URLはコピーして自分の AI に渡すだけで、説明・ベースURL・キーが
// URL の中に入っている。URLを開けない／読み取れない AI には
// 接続メッセージを貼って渡す（2026-12-24: URLだけの形で繋がらない
// AI があったため接続メッセージ表示を復活）。
// コピーした方は表示が消えるが、もう一方は残る（URLをコピーして
// AIが開けなかったときに、接続メッセージへ切り替えられるように）。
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
import { buildAiConnectUrl } from '@/lib/ai-connect-url';
import { buildAiEditConnectionMessage } from '@/lib/event-ai-edit-guide';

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
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [issuedKey, setIssuedKey] = useState<string | null>(null);
  const [urlCopied, setUrlCopied] = useState(false);
  const [messageCopied, setMessageCopied] = useState(false);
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
      setIssuedToken(
        typeof data.connectToken === 'string' ? data.connectToken : null,
      );
      setIssuedKey(typeof data.key === 'string' ? data.key : null);
      setUrlCopied(false);
      setMessageCopied(false);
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

  // 発行直後に連携URL（主）と接続メッセージ（予備）を出す。
  // URL 内はキーとは別の1回限り・24時間期限のトークンで、説明・
  // ベースURL・キーは URL の中に入っている。接続メッセージには
  // ガイドURL・実イベントID入りのベースURL・実キーが入っている。
  // コピーした方は表示が消えるが、もう一方は残る。
  const connectUrl =
    issuedToken && origin
      ? buildAiConnectUrl({ origin, token: issuedToken })
      : null;
  const connectionMessage =
    issuedKey && origin
      ? buildAiEditConnectionMessage({ origin, eventId, key: issuedKey })
      : null;

  const handleUrlCopied = () => {
    setIssuedToken(null);
    setUrlCopied(true);
  };

  const handleMessageCopied = () => {
    setIssuedKey(null);
    setMessageCopied(true);
  };

  const handleCopyConnectUrl = async () => {
    if (!connectUrl) return;
    try {
      await navigator.clipboard.writeText(connectUrl);
      handleUrlCopied();
    } catch {
      // コピーできない環境では表示から手動でコピーしてもらう
      // （手動コピーでも onCopy で表示が消える）。
    }
  };

  const handleCopyConnectionMessage = async () => {
    if (!connectionMessage) return;
    try {
      await navigator.clipboard.writeText(connectionMessage);
      handleMessageCopied();
    } catch {
      // コピーできない環境では表示から手動でコピーしてもらう
      // （手動コピーでも onCopy で表示が消える）。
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

      {(connectUrl || connectionMessage) && (
        <div
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 12,
            backgroundColor: '#fffbeb',
            border: '1px solid #fde68a',
          }}
        >
          {connectUrl && (
            <>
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
                onCopy={handleUrlCopied}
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
                {adminText(locale, 'aiEditCopyConnectUrlButton')}
              </button>
            </>
          )}
          {connectionMessage && (
            <div style={{ marginTop: connectUrl ? 20 : 0 }}>
              <span style={{ display: 'block', fontSize: 14, fontWeight: 700 }}>
                {adminText(locale, 'aiEditConnectMessageLabel')}
              </span>
              <p
                style={{
                  fontSize: 12.5,
                  color: '#92400e',
                  lineHeight: 1.7,
                  margin: '6px 0 0',
                }}
              >
                {adminText(locale, 'aiEditConnectMessageNote')}
              </p>
              <textarea
                readOnly
                value={connectionMessage}
                onCopy={handleMessageCopied}
                rows={12}
                style={{
                  display: 'block',
                  width: '100%',
                  fontSize: 12.5,
                  lineHeight: 1.6,
                  backgroundColor: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginTop: 8,
                  boxSizing: 'border-box',
                  resize: 'vertical',
                }}
              />
              <button
                onClick={() => void handleCopyConnectionMessage()}
                style={{
                  ...smallButtonStyle,
                  display: 'block',
                  width: '100%',
                  marginTop: 10,
                  padding: '12px 22px',
                  fontSize: 14,
                }}
              >
                {adminText(locale, 'aiEditCopyConnectMessageButton')}
              </button>
            </div>
          )}
        </div>
      )}
      {urlCopied && !connectUrl && (
        <p style={{ fontSize: 13, color: '#166534', marginTop: 16 }}>
          {adminText(locale, 'aiEditConnectUrlCopiedNote')}
        </p>
      )}
      {messageCopied && !connectionMessage && (
        <p style={{ fontSize: 13, color: '#166534', marginTop: 16 }}>
          {adminText(locale, 'aiEditConnectMessageCopiedNote')}
        </p>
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
