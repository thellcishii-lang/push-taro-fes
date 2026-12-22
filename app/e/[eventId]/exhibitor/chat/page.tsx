'use client';

// app/e/[eventId]/exhibitor/chat/page.tsx
// 出店者のチャット入口 = トーク一覧（ハブ）。LINE のトーク一覧と
// 同じ形で、主催者・お客さまとのチャット・全体（自店のオープン
// チャット）を行に並べ、新着が上に来る。
// 行は「アイコン＋名前＋ひとこと」、右端に最終活動時刻と未読数。
// 背景は黒（ダーク）で統一する。
// 行を選ぶと会話は全画面のトーク画面に切り替わり、トーク画面の
// 戻るボタンで一覧に戻る（来場者側のハブと同じ形。2026-12-07 の
// E2E 指摘で、一覧の下に会話が差し込まれる形から改めた）。
// 埋め込み表示（消込画面の重ね表示の中）では、ハブ上部の「←」は
// 出さない。外へ出るのは重ね表示側の右上「閉じる」だけにする
// （トーク画面から一覧への戻るボタンは埋め込みでも残す）。
// 会話は相手が左（アイコン＋名前）、自分が右。入力欄は LINE 式で
// 「＋」からカメラ/写真（画像メッセージ）を送れる。
// チャット用の一言（chatComment）とアイコンの編集は E3 で
// 自分専用AI（消込画面のAI連携）へ移した。このハブの一覧画面には
// 読み取りプレビューとAI連携への案内だけを置く。チャット自体の
// 送受信と有料有効化（chatActive）は従来どおり手動UI。
// ログインは消込画面と同じセッション（exhibitor-login の
// カスタムトークン）をそのまま使う。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { User, onAuthStateChanged } from 'firebase/auth';
import { auth } from '@/lib/firebase-client';
import { normalizeLocale, type Locale } from '@/lib/i18n';
import { redeemText } from '@/lib/ui-text';
import { syncAppBadge } from '@/lib/app-badge';
import { parseExhibitorSessionUid } from '@/lib/exhibitor-session-uid';
import {
  chatIconOrDefault,
  formatHubTime,
  isChatIconImageUrl,
  sortHubRows,
  type HubRow,
} from '@/lib/chat-hub';
import {
  ChatMessages,
  type ChatMessageItem,
} from '@/components/ChatMessages';
import { ChatComposer } from '@/components/ChatComposer';
import { OperatorChatPushButton } from '@/components/OperatorChatPushButton';
import { useEmbeddedView } from '@/lib/chat-embed';

interface ThreadItem {
  id: string;
  pairType: string;
  memberName: string;
  memberIconUrl: string | null;
  status: string;
  lastMessageText: string;
  lastSender: string;
  lastMessageAt: string;
  unread: number;
}

interface MessageItem {
  id: string;
  sender: string;
  text: string;
  imageUrl: string | null;
  translations: Partial<Record<Locale, string>>;
  createdAt: string;
}

interface OpenMessageItem {
  id: string;
  senderName: string;
  posterIconUrl: string | null;
  text: string;
  hidden: boolean;
  createdAt: string;
}

interface Summary {
  chat: {
    shopMode: string;
    shopChatPrice: number | null;
    organizerShopEnabled: boolean;
  };
  exhibitor: { id: string; name: string; chatComment: string; chatIconUrl: string | null; chatActive: boolean };
  organizerIconUrl: string | null;
  inquiryAvailable: boolean;
  threads: ThreadItem[];
  totalUnread: number;
  roomAvailable: boolean;
  roomLastMessageText: string;
  roomLastMessageAt: string;
  organizerComment: string;
}

const hubContainerStyle: React.CSSProperties = {
  padding: '16px 16px 32px',
  maxWidth: 480,
  margin: '0 auto',
  fontFamily: 'sans-serif',
  minHeight: '100vh',
  backgroundColor: '#0a0a0a',
  color: '#f5f5f5',
};

const darkCardStyle: React.CSSProperties = {
  backgroundColor: '#171717',
  borderRadius: 12,
  padding: '14px 16px',
  marginTop: 14,
};

const smallButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  fontSize: 12.5,
  fontWeight: 700,
  borderRadius: 10,
  border: '1px solid #404040',
  backgroundColor: '#262626',
  color: '#f5f5f5',
  cursor: 'pointer',
};

const talkBackButtonStyle: React.CSSProperties = {
  fontSize: 20,
  fontWeight: 700,
  color: '#f5f5f5',
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  padding: '2px 6px 2px 0',
};

export default function ExhibitorChatPage() {
  const params = useParams<{ eventId: string }>();
  const eventId = params.eventId;
  const [locale, setLocale] = useState<Locale>('ja');
  const [user, setUser] = useState<User | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showRoom, setShowRoom] = useState(false);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [roomMessages, setRoomMessages] = useState<OpenMessageItem[]>([]);
  // 消込画面の重ね表示（iframe）の中で開かれた場合は、特設サイト入口を
  // 通常遷移にして iframe の入れ子を作らない（lib/chat-embed.ts 参照）
  const embedded = useEmbeddedView();
  const threadListRef = useRef<HTMLDivElement>(null);
  const lastThreadMessageIdRef = useRef<string | null>(null);

  // 別イベントの出店者セッション保持中は、このイベントのチャット API が
  // 403 になる（Auth のセッションはオリジンに1つだけ）。その場合は
  // 汎用の読み込み失敗ではなく、消込画面でのログインし直しを案内する。
  const sessionRef = user ? parseExhibitorSessionUid(user.uid) : null;
  const foreignExhibitorSession =
    sessionRef !== null && sessionRef.eventId !== eventId;

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(`event-locale:${eventId}`);
      if (stored) setLocale(normalizeLocale(stored));
    } catch {
      // 読めなくても続行する
    }
    return onAuthStateChanged(auth, (u) => setUser(u));
  }, [eventId]);

  const callApi = useCallback(
    async (path: string, init?: RequestInit) => {
      if (!user) throw new Error('login required');
      const idToken = await user.getIdToken();
      const res = await fetch(path, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
          ...(init?.headers ?? {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === 'string'
            ? data.error
            : redeemText(locale, 'chatLoadFailed'),
        );
      }
      return data as Record<string, unknown>;
    },
    [user, locale],
  );

  const loadSummary = useCallback(async () => {
    if (!user) return;
    try {
      const data = await callApi(`/api/events/${eventId}/chat/exhibitor`);
      setSummary(data as unknown as Summary);
    } catch {
      setLoadFailed(true);
    }
  }, [user, eventId, callApi]);

  const loadMessages = useCallback(async () => {
    if (!user || !selectedId) return;
    try {
      const data = await callApi(
        `/api/events/${eventId}/chat/exhibitor/threads/${selectedId}`,
      );
      setMessages((data.messages as MessageItem[]) ?? []);
    } catch {
      // 会話の失敗は静かに
    }
  }, [user, eventId, selectedId, callApi]);

  const loadRoom = useCallback(async () => {
    if (!user || !summary?.roomAvailable) return;
    try {
      const data = await callApi(`/api/events/${eventId}/chat/exhibitor/room`);
      setRoomMessages((data.messages as OpenMessageItem[]) ?? []);
    } catch {
      // ルームの失敗は静かに
    }
  }, [user, eventId, summary?.roomAvailable, callApi]);

  useEffect(() => {
    void loadSummary();
    if (!user) return;
    const timer = setInterval(() => void loadSummary(), 15000);
    return () => clearInterval(timer);
  }, [loadSummary, user]);

  // ホーム画面アイコンのバッジを未読合計に合わせる。要約は定期的に
  // 再取得するので、会話を読んだ後も自然に追いつく。
  useEffect(() => {
    if (summary) syncAppBadge(summary.totalUnread);
  }, [summary]);

  useEffect(() => {
    void loadMessages();
    if (!selectedId) return;
    const timer = setInterval(() => void loadMessages(), 5000);
    return () => clearInterval(timer);
  }, [loadMessages, selectedId]);

  useEffect(() => {
    void loadRoom();
  }, [loadRoom]);

  // 新しい発言が来たら会話の一覧を一番下に合わせる（LINE と同じ挙動）。
  // 一覧の末尾が変わったときだけ動かすので、定期読み込みで
  // 同じ内容が来てもスクロール位置は動かない。
  useEffect(() => {
    const lastId =
      messages.length > 0 ? messages[messages.length - 1].id : null;
    if (lastId === lastThreadMessageIdRef.current) return;
    lastThreadMessageIdRef.current = lastId;
    const el = threadListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const selectedThread =
    summary?.threads.find((t) => t.id === selectedId) ?? null;

  const sendReply = async (
    text: string,
    imageUrl: string | null,
  ): Promise<boolean> => {
    if (!selectedId || busy) return false;
    setBusy(true);
    setActionMessage('');
    try {
      await callApi(
        `/api/events/${eventId}/chat/exhibitor/threads/${selectedId}`,
        {
          method: 'POST',
          body: JSON.stringify({ text, imageUrl }),
        },
      );
      await Promise.all([loadMessages(), loadSummary()]);
      return true;
    } catch (e) {
      setActionMessage(
        e instanceof Error ? e.message : redeemText(locale, 'chatSendFailed'),
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const uploadImage = async (file: File): Promise<string> => {
    if (!user) throw new Error('login required');
    const idToken = await user.getIdToken();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/events/${eventId}/chat/images`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || typeof data.url !== 'string') {
      throw new Error('upload failed');
    }
    return data.url as string;
  };

  const translate = async (item: ChatMessageItem): Promise<string | null> => {
    if (!selectedId) return null;
    try {
      const data = await callApi(`/api/events/${eventId}/chat/translate`, {
        method: 'POST',
        body: JSON.stringify({
          scope: 'thread',
          threadId: selectedId,
          messageId: item.id,
          locale,
        }),
      });
      return typeof data.translated === 'string' ? data.translated : null;
    } catch {
      return null;
    }
  };

  const startOrganizerThread = async () => {
    if (busy) return;
    setBusy(true);
    setActionMessage('');
    try {
      const data = await callApi(`/api/events/${eventId}/chat/exhibitor`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadSummary();
      const thread = data.thread as { id?: string } | undefined;
      if (thread?.id) {
        setSelectedId(thread.id);
      }
    } catch (e) {
      setActionMessage(
        e instanceof Error ? e.message : redeemText(locale, 'chatSendFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    setActionMessage('');
    try {
      await callApi(`/api/events/${eventId}/chat/exhibitor`, {
        method: 'PATCH',
        body: JSON.stringify({ chatActive: next }),
      });
      await loadSummary();
    } catch (e) {
      setActionMessage(
        e instanceof Error ? e.message : redeemText(locale, 'chatSendFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const setRoomHidden = async (message: OpenMessageItem, hidden: boolean) => {
    setActionMessage('');
    try {
      await callApi(`/api/events/${eventId}/chat/exhibitor/room`, {
        method: 'POST',
        body: JSON.stringify({ messageId: message.id, hidden }),
      });
      await loadRoom();
    } catch (e) {
      setActionMessage(
        e instanceof Error ? e.message : redeemText(locale, 'chatSendFailed'),
      );
    }
  };

  const threadTitle = (thread: ThreadItem): string =>
    thread.pairType === 'exhibitor-organizer'
      ? redeemText(locale, 'chatFromOrganizer')
      : thread.memberName || redeemText(locale, 'chatFromCustomer');

  // トーク一覧の行（並びは sortHubRows が新着順に揃える）
  const buildRows = (data: Summary): HubRow[] => {
    const rows: HubRow[] = [];
    const organizerThread = data.threads.find(
      (t) => t.pairType === 'exhibitor-organizer',
    );
    if (data.chat.organizerShopEnabled) {
      rows.push({
        key: 'organizer',
        kind: 'organizer',
        name: redeemText(locale, 'chatFromOrganizer'),
        comment: data.organizerComment,
        icon: chatIconOrDefault(data.organizerIconUrl, '⛩️'),
        preview: organizerThread?.lastMessageText ?? '',
        lastActivityAt: organizerThread?.lastMessageAt || null,
        unread: organizerThread?.unread ?? 0,
        defaultOrder: 0,
      });
    }
    data.threads
      .filter((t) => t.pairType === 'member-exhibitor')
      .forEach((thread, index) => {
        rows.push({
          key: `customer:${thread.id}`,
          kind: 'customer',
          name: threadTitle(thread),
          comment: '',
          icon: chatIconOrDefault(thread.memberIconUrl, '👤'),
          preview: thread.lastMessageText,
          lastActivityAt: thread.lastMessageAt || null,
          unread: thread.unread,
          defaultOrder: 10 + index,
        });
      });
    if (data.roomAvailable) {
      rows.push({
        key: 'open',
        kind: 'open',
        name: redeemText(locale, 'hubOpenRow'),
        comment: data.exhibitor.chatComment,
        icon: '💬',
        preview: data.roomLastMessageText,
        lastActivityAt: data.roomLastMessageAt || null,
        unread: 0,
        defaultOrder: 30,
      });
    }
    return sortHubRows(rows);
  };

  const handleRow = (row: HubRow) => {
    if (!summary) return;
    if (row.kind === 'organizer') {
      const thread = summary.threads.find(
        (t) => t.pairType === 'exhibitor-organizer',
      );
      if (thread) {
        setSelectedId(thread.id);
      } else {
        void startOrganizerThread();
      }
      return;
    }
    if (row.kind === 'customer') {
      setSelectedId(row.key.split(':')[1] ?? null);
      return;
    }
    if (row.kind === 'open') {
      setShowRoom(true);
      return;
    }
  };

  const rows = summary ? buildRows(summary) : [];

  const conversationItems: ChatMessageItem[] = messages.map((m) => ({
    id: m.id,
    mine: m.sender === 'exhibitor',
    icon:
      m.sender === 'ai'
        ? '🤖'
        : selectedThread?.pairType === 'exhibitor-organizer'
          ? (summary?.organizerIconUrl ?? '⛩️')
          : (selectedThread?.memberIconUrl ?? '👤'),
    senderName:
      m.sender === 'organizer'
        ? redeemText(locale, 'chatFromOrganizer')
        : m.sender === 'ai'
          ? 'AI'
          : m.sender === 'member'
            ? selectedThread
              ? threadTitle(selectedThread)
              : ''
            : '',
    text: m.text,
    imageUrl: m.imageUrl,
    translations: m.translations,
  }));

  // 会話（1対1トーク／オープンチャット）を開いている間は、一覧を
  // 隠して全画面のトーク画面に切り替える（来場者側と同じ形）。
  const roomOpen = showRoom && !!summary?.roomAvailable;
  const inTalk = selectedThread !== null || roomOpen;

  const backToList = () => {
    setSelectedId(null);
    setShowRoom(false);
  };

  return (
    <main
      style={
        inTalk
          ? {
              ...hubContainerStyle,
              height: '100dvh',
              display: 'flex',
              flexDirection: 'column',
            }
          : hubContainerStyle
      }
    >
      {!inTalk && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {!embedded && (
              <a
                href={`/e/${eventId}/redeem`}
                aria-label="back"
                style={{
                  fontSize: 20,
                  fontWeight: 700,
                  color: '#f5f5f5',
                  textDecoration: 'none',
                  padding: '2px 6px 2px 0',
                }}
              >
                ←
              </a>
            )}
            <h1 style={{ fontSize: 20, fontWeight: 800, margin: 0, flex: 1 }}>
              💬 {redeemText(locale, 'chatTitle')}
              {summary && summary.totalUnread > 0 && (
                <span
                  style={{
                    marginLeft: 8,
                    backgroundColor: '#dc2626',
                    color: '#fff',
                    fontSize: 12.5,
                    fontWeight: 800,
                    borderRadius: 999,
                    padding: '2px 9px',
                    verticalAlign: 'middle',
                  }}
                >
                  {summary.totalUnread}
                </span>
              )}
            </h1>
          </div>

          <OperatorChatPushButton
            endpoint={`/api/events/${eventId}/chat/exhibitor/push-token`}
          />

          {summary?.chat.shopMode === 'paid' && (
            <section style={darkCardStyle}>
              <h2 style={{ fontSize: 15, fontWeight: 800, margin: 0 }}>
                {redeemText(locale, 'chatActivateTitle')}
                {summary.exhibitor.chatActive && (
                  <span
                    style={{
                      marginLeft: 8,
                      fontSize: 12,
                      fontWeight: 800,
                      color: '#4ade80',
                    }}
                  >
                    {redeemText(locale, 'chatActiveLabel')}
                  </span>
                )}
              </h2>
              <p style={{ fontSize: 13.5, lineHeight: 1.7, marginTop: 8 }}>
                {redeemText(locale, 'chatActivateNote')}
                {summary.chat.shopChatPrice != null &&
                  ` ¥${summary.chat.shopChatPrice.toLocaleString()}`}
              </p>
              <button
                type="button"
                style={smallButtonStyle}
                disabled={busy}
                onClick={() =>
                  void toggleActive(!summary.exhibitor.chatActive)
                }
              >
                {summary.exhibitor.chatActive
                  ? redeemText(locale, 'chatDeactivateButton')
                  : redeemText(locale, 'chatActivateButton')}
              </button>
            </section>
          )}

          {summary && (
            <section style={darkCardStyle}>
              <h2 style={{ fontSize: 15, fontWeight: 800, margin: 0 }}>
                {redeemText(locale, 'aiPreviewTitle')}
              </h2>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  marginTop: 10,
                }}
              >
                {summary.exhibitor.chatIconUrl &&
                isChatIconImageUrl(summary.exhibitor.chatIconUrl) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={summary.exhibitor.chatIconUrl}
                    alt=""
                    width={44}
                    height={44}
                    style={{ borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    style={{ fontSize: 30, flexShrink: 0, lineHeight: 1 }}
                  >
                    {chatIconOrDefault(summary.exhibitor.chatIconUrl, '🏮')}
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 14.5, fontWeight: 800, margin: 0 }}>
                    {summary.exhibitor.name}
                  </p>
                  <p
                    style={{
                      fontSize: 12.5,
                      color: '#a3a3a3',
                      margin: '2px 0 0',
                      lineHeight: 1.6,
                    }}
                  >
                    {summary.exhibitor.chatComment?.trim()
                      ? summary.exhibitor.chatComment
                      : `${redeemText(locale, 'profileChatCommentLabel')}: ${redeemText(locale, 'aiPreviewNotSet')}`}
                  </p>
                </div>
              </div>
              <p
                style={{
                  fontSize: 12.5,
                  color: '#a3a3a3',
                  marginTop: 10,
                  lineHeight: 1.6,
                }}
              >
                {redeemText(locale, 'aiEditViaAiNote')}
              </p>
              {/* 埋め込み表示では消込画面の重ね表示の中なので、消込画面への
                  リンクは出さない（閉じれば下の消込画面に戻る） */}
              {!embedded && (
              <a
                href={`/e/${eventId}/redeem`}
                style={{
                  ...smallButtonStyle,
                  display: 'inline-block',
                  marginTop: 10,
                  textDecoration: 'none',
                }}
              >
                {redeemText(locale, 'aiEditOpenButton')}
              </a>
              )}
            </section>
          )}

          {summary && rows.length === 0 && (
            <p style={{ fontSize: 14, color: '#a3a3a3', marginTop: 14 }}>
              {redeemText(locale, 'chatInboxEmpty')}
            </p>
          )}
          {summary && rows.length > 0 && (
            <div style={{ marginTop: 8 }}>
              {rows.map((row) => {
                const time = formatHubTime(
                  row.lastActivityAt,
                  new Date(),
                  redeemText(locale, 'hubYesterday'),
                );
                return (
                  <button
                    key={row.key}
                    type="button"
                    disabled={busy}
                    onClick={() => handleRow(row)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      width: '100%',
                      padding: '10px 4px',
                      borderBottom: '1px solid #262626',
                      borderTop: 'none',
                      borderLeft: 'none',
                      borderRight: 'none',
                      background: 'none',
                      color: '#f5f5f5',
                      textAlign: 'left',
                      cursor: 'pointer',
                      boxSizing: 'border-box',
                    }}
                  >
                    <span
                      aria-hidden
                      style={{
                        flexShrink: 0,
                        width: 48,
                        height: 48,
                        borderRadius: '50%',
                        backgroundColor: '#262626',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 23,
                        overflow: 'hidden',
                      }}
                    >
                      {isChatIconImageUrl(row.icon) ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={row.icon}
                          alt=""
                          style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            display: 'block',
                          }}
                        />
                      ) : (
                        row.icon
                      )}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span
                        style={{
                          display: 'block',
                          fontSize: 15,
                          fontWeight: 700,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {row.name}
                      </span>
                      {row.comment && (
                        <span
                          style={{
                            display: 'block',
                            fontSize: 12.5,
                            color: '#7dd3c8',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 1,
                          }}
                        >
                          {row.comment}
                        </span>
                      )}
                      {row.preview && (
                        <span
                          style={{
                            display: 'block',
                            fontSize: 12.5,
                            color: '#a3a3a3',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 1,
                          }}
                        >
                          {row.preview}
                        </span>
                      )}
                    </span>
                    <span
                      style={{
                        flexShrink: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-end',
                        gap: 4,
                      }}
                    >
                      {time && (
                        <span style={{ fontSize: 11.5, color: '#a3a3a3' }}>
                          {time}
                        </span>
                      )}
                      {row.unread > 0 && (
                        <span
                          style={{
                            backgroundColor: '#dc2626',
                            color: '#fff',
                            fontSize: 11.5,
                            fontWeight: 800,
                            borderRadius: 999,
                            padding: '1px 7px',
                          }}
                        >
                          {row.unread}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {loadFailed && (
        <p style={{ fontSize: 14, color: '#f87171', marginTop: 14 }}>
          {foreignExhibitorSession
            ? redeemText(locale, 'chatForeignSessionNote')
            : redeemText(locale, 'chatLoadFailed')}
        </p>
      )}

      {selectedThread && (
        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
          }}
        >
          <h2
            style={{
              fontSize: 15.5,
              fontWeight: 800,
              margin: 0,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <button
              type="button"
              aria-label="back"
              onClick={backToList}
              style={talkBackButtonStyle}
            >
              ←
            </button>
            <span
              aria-hidden
              style={{
                marginRight: 6,
                width: 26,
                height: 26,
                borderRadius: '50%',
                backgroundColor: '#262626',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 14,
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              {(() => {
                const headerIcon =
                  selectedThread.pairType === 'exhibitor-organizer'
                    ? (summary?.organizerIconUrl ?? '⛩️')
                    : (selectedThread.memberIconUrl ?? '👤');
                return isChatIconImageUrl(headerIcon) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={headerIcon}
                    alt=""
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                ) : (
                  headerIcon
                );
              })()}
            </span>
            {threadTitle(selectedThread)}
          </h2>
          <div
            ref={threadListRef}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              marginTop: 12,
            }}
          >
            <ChatMessages
              locale={locale}
              dict="redeem"
              tone="dark"
              messages={conversationItems}
              onTranslate={translate}
            />
          </div>
          <div style={{ flexShrink: 0, marginTop: 14 }}>
            <ChatComposer
              locale={locale}
              dict="redeem"
              tone="dark"
              placeholder={redeemText(locale, 'chatMessagePlaceholder')}
              sendLabel={redeemText(locale, 'chatSend')}
              disabled={busy}
              onSend={sendReply}
              uploadImage={uploadImage}
            />
          </div>
        </section>
      )}

      {roomOpen && (
        <section
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
          }}
        >
          <h2
            style={{
              fontSize: 15.5,
              fontWeight: 800,
              margin: 0,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <button
              type="button"
              aria-label="back"
              onClick={backToList}
              style={talkBackButtonStyle}
            >
              ←
            </button>
            {redeemText(locale, 'chatOpenRoomTitle')}
          </h2>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              marginTop: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {roomMessages.map((message) => (
              <div
                key={message.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid #333333',
                  backgroundColor: message.hidden ? '#111111' : '#1f1f1f',
                }}
              >
                <span
                  aria-hidden
                  style={{
                    flexShrink: 0,
                    width: 30,
                    height: 30,
                    borderRadius: '50%',
                    backgroundColor: '#262626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 15,
                    overflow: 'hidden',
                  }}
                >
                  {message.posterIconUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={message.posterIconUrl}
                      alt=""
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'cover',
                        display: 'block',
                      }}
                    />
                  ) : (
                    '💬'
                  )}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: '#a3a3a3',
                    }}
                  >
                    {message.senderName}
                  </span>
                  {message.hidden && (
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: '#f87171',
                      }}
                    >
                      {redeemText(locale, 'chatHiddenLabel')}
                    </span>
                  )}
                  <span
                    style={{
                      display: 'block',
                      fontSize: 14,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {message.text}
                  </span>
                </div>
                <button
                  type="button"
                  style={smallButtonStyle}
                  onClick={() =>
                    void setRoomHidden(message, !message.hidden)
                  }
                >
                  {message.hidden
                    ? redeemText(locale, 'chatShow')
                    : redeemText(locale, 'chatHide')}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {actionMessage && (
        <p style={{ fontSize: 13.5, color: '#f87171', marginTop: 12 }}>
          {actionMessage}
        </p>
      )}

    </main>
  );
}
