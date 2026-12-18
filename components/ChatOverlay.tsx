'use client';

// components/ChatOverlay.tsx
// チャット画面をアプリの中で開く全画面オーバーレイ。
// 別タブや画面遷移にせず、呼び出し元の画面の上に重ねて出すことで、
// 「閉じる」1タップで元の画面（状態・スクロール位置そのまま）に
// 戻れるようにする。閉じると iframe ごとアンマウントされる。
// 開く URL には埋め込みマーカー（?embed=1）を付ける。中で開かれた
// 画面はそれを検知して、外へ出る入口を出さない（iframe の入れ子
// 禁止。lib/chat-embed.ts 参照）。初詣の SiteViewer と同じ作法。
import { useEffect } from 'react';
import type { Locale } from '@/lib/i18n';
import { uiText } from '@/lib/ui-text';
import { withEmbedMarker } from '@/lib/chat-embed';

const ACCENT = '#6D28D9';

interface ChatOverlayProps {
  locale: Locale;
  onClose: () => void;
  /** 開く URL（アプリ内ページ）。 */
  url: string;
  /** ダイアログの見出し。省略時は「チャット」。 */
  title?: string;
}

export function ChatOverlay({
  locale,
  onClose,
  url,
  title,
}: ChatOverlayProps) {
  const heading = title ?? uiText(locale, 'chatTitle');
  // 開いている間は背面の画面をスクロールさせない
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#ffffff',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          borderBottom: '1px solid #e2e8f0',
          backgroundColor: '#ffffff',
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
          {heading}
        </span>
        <button
          type="button"
          onClick={onClose}
          style={{
            padding: '7px 16px',
            fontSize: 13.5,
            fontWeight: 700,
            borderRadius: 999,
            border: `1px solid ${ACCENT}`,
            backgroundColor: '#ffffff',
            color: ACCENT,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          {uiText(locale, 'chatCloseLabel')}
        </button>
      </div>
      <iframe
        src={withEmbedMarker(url)}
        title={heading}
        style={{
          flex: 1,
          width: '100%',
          border: 'none',
          display: 'block',
          backgroundColor: '#ffffff',
        }}
      />
    </div>
  );
}
