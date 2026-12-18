'use client';

// app/portal/chat/[threadId]/page.tsx
// イベント終了後にポータルへ残った問い合わせチャットの読み取り専用
// 表示。イベントは終わっているため返信はできない。開いた時点で
// 本人の未読は消える（API 側）。
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from '@/lib/firebase-client';
import { ensureVisitorUser } from '@/lib/visitor-session';
import { SUPPORTED_LOCALES, type Locale } from '@/lib/i18n';
import { uiText } from '@/lib/ui-text';
import {
  ChatMessages,
  type ChatMessageItem,
} from '@/components/ChatMessages';

interface ArchivedThread {
  id: string;
  pairType: string;
  exhibitorName: string | null;
  eventName: string;
  archivedAt: string;
}

interface ArchivedMessage {
  id: string;
  sender: string;
  text: string;
  imageUrl: string | null;
  createdAt: string;
}

export default function PortalArchivedChatPage() {
  const params = useParams<{ threadId: string }>();
  const threadId = params.threadId;
  const [locale, setLocale] = useState<Locale>('ja');
  const [thread, setThread] = useState<ArchivedThread | null>(null);
  const [messages, setMessages] = useState<ArchivedMessage[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem('portal-locale');
      if (stored && (SUPPORTED_LOCALES as readonly string[]).includes(stored)) {
        setLocale(stored as Locale);
      }
    } catch {
      // 言語の復元に失敗しても既定（日本語）で続ける
    }
    let cancelled = false;
    const load = async (u: User) => {
      try {
        const idToken = await u.getIdToken();
        const res = await fetch(`/api/portal/chat/${threadId}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!res.ok) throw new Error('load failed');
        const json = await res.json();
        if (cancelled) return;
        setThread(json.thread as ArchivedThread);
        setMessages((json.messages as ArchivedMessage[]) ?? []);
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
    };
    const unsub = onAuthStateChanged(auth, (u) => {
      if (u) void load(u);
    });
    void ensureVisitorUser(auth).then((u) => {
      if (!u && !cancelled) setLoadFailed(true);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [threadId]);

  const title = thread
    ? thread.pairType === 'member-exhibitor'
      ? (thread.exhibitorName ?? thread.eventName)
      : thread.eventName
    : '';

  const items: ChatMessageItem[] = messages.map((message) => ({
    id: message.id,
    mine: message.sender === 'member',
    icon:
      message.sender === 'exhibitor'
        ? '🏪'
        : message.sender === 'ai'
          ? '🤖'
          : '🎪',
    senderName:
      message.sender === 'exhibitor'
        ? (thread?.exhibitorName ?? '')
        : (thread?.eventName ?? ''),
    text: message.text,
    imageUrl: message.imageUrl,
    translations: {},
  }));

  return (
    <main
      style={{
        padding: '16px 16px 32px',
        maxWidth: 480,
        margin: '0 auto',
        fontFamily: 'sans-serif',
        backgroundColor: '#f8fafc',
        minHeight: '100vh',
        boxSizing: 'border-box',
        color: '#0f172a',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <a
          href="/portal"
          aria-label={uiText(locale, 'portalChatBack')}
          style={{
            fontSize: 20,
            fontWeight: 700,
            color: '#0f172a',
            textDecoration: 'none',
            padding: '2px 6px 2px 0',
          }}
        >
          ←
        </a>
        <h1 style={{ fontSize: 19, fontWeight: 800, margin: 0, flex: 1 }}>
          {title || uiText(locale, 'chatTitle')}
        </h1>
      </div>
      <p style={{ fontSize: 12.5, color: '#64748b', marginTop: 8 }}>
        {uiText(locale, 'portalChatArchivedNote')}
      </p>

      {loadFailed && (
        <p style={{ fontSize: 14, color: '#b91c1c', marginTop: 16 }}>
          {uiText(locale, 'portalChatLoadFailed')}
        </p>
      )}
      {!thread && !loadFailed && (
        <p style={{ fontSize: 14, color: '#64748b', marginTop: 16 }}>
          {uiText(locale, 'loading')}
        </p>
      )}
      {thread && (
        <div style={{ marginTop: 16 }}>
          <ChatMessages
            messages={items}
            locale={locale}
            dict="ui"
            tone="light"
            onTranslate={async () => null}
          />
        </div>
      )}
    </main>
  );
}
