'use client';

// app/event-admin/[eventId]/AdminNav.tsx
// 管理画面の共通ナビ。
// AdminShell のサイドバー（PC）とアコーディオン（スマホ）の中に置かれる。
// plain=true のときはサイドバー用にカード枠なし、通常はスマホ用に
// 白カードの中にアイコン付きメニューを縦に並べる。
// 現在地はどちらもバイオレットの塗りつぶしで示す（承認済みモック準拠）。
// 構造: イベント内の画面では、先頭に「イベント一覧」への戻りリンク、
// その下にイベント名（見出し）、続いてイベントメニュー
// （ダッシュボード → AI連携（番号なし） → ①タイムテーブル → ②プッシュ＋消込 →
// ③予約配信 → ④クーポン管理 → ⑤設定 → ⑥チャット）
// を並べ、今どのイベントの中にいるかがサイドバーで分かるようにする。
// イベントのダッシュボード（/event-admin/[eventId]）を開いた時点で
// サイドバーがこのイベントメニューに切り替わる。
// eventId が無い場合（主催者トップ）はイベント設定を現在地として出し、
// その下に AI連携への導線を出す。AI連携はイベント単位なので、
// aiEvents で受け取ったイベントが1つならそのイベントの画面へ直行、
// 複数ならイベント名付きで1行ずつ並べて選べるようにする（初詣と同形）。
// イベントが無い場合は AI連携の行を出さない。
// 上限警告バナー（CapWarningBanner）は各画面のコンテンツ側で描画する。
import type { ReactNode } from 'react';
import { adminText } from '@/lib/ui-text';
import type { Locale } from '@/lib/i18n';
import { ADMIN_CARD_BORDER, ADMIN_CARD_SHADOW, ADMIN_VIOLET } from '@/components/AdminBrand';

function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      {children}
    </svg>
  );
}

const eventIcon = (
  <NavIcon>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10h18M8 3v4M16 3v4" />
  </NavIcon>
);

const dashboardIcon = (
  <NavIcon>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </NavIcon>
);

const settingsIcon = (
  <NavIcon>
    <circle cx="12" cy="12" r="3.2" />
    <path d="M12 4.6v2.6M12 16.8v2.6M4.6 12h2.6M16.8 12h2.6M6.8 6.8l1.8 1.8M15.4 15.4l1.8 1.8M17.2 6.8l-1.8 1.8M8.6 15.4l-1.8 1.8" />
  </NavIcon>
);

const pushIcon = (
  <NavIcon>
    <path d="M22 2 11 13" />
    <path d="M22 2 15 22l-4-9-9-4z" />
  </NavIcon>
);

const scheduleIcon = (
  <NavIcon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </NavIcon>
);

const couponsIcon = (
  <NavIcon>
    <path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6z" />
    <path d="M13 5v2M13 11v2M13 17v2" />
  </NavIcon>
);

const chatIcon = (
  <NavIcon>
    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
  </NavIcon>
);

const gearIcon = (
  <NavIcon>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </NavIcon>
);

const aiIcon = (
  <NavIcon>
    <path d="M12 3.5 13.7 8.6 19 10.3 13.7 12 12 17.1 10.3 12 5 10.3 10.3 8.6z" />
    <path d="M18.6 15.6l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z" />
  </NavIcon>
);

const itemBaseStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '12px 14px',
  fontSize: 15,
  fontWeight: 700,
  borderRadius: 12,
  textDecoration: 'none',
};

const itemLinkStyle: React.CSSProperties = {
  ...itemBaseStyle,
  color: '#26233B',
};

const itemCurrentStyle: React.CSSProperties = {
  ...itemBaseStyle,
  backgroundColor: ADMIN_VIOLET,
  color: '#ffffff',
  boxShadow: '0 4px 12px rgba(14, 127, 196, 0.30)',
};

const cardNavStyle: React.CSSProperties = {
  marginTop: 18,
  backgroundColor: '#ffffff',
  border: `1px solid ${ADMIN_CARD_BORDER}`,
  borderRadius: 18,
  boxShadow: ADMIN_CARD_SHADOW,
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const plainNavStyle: React.CSSProperties = {
  marginTop: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const backLinkStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '8px 14px',
  fontSize: 13.5,
  fontWeight: 600,
  color: '#64748b',
  textDecoration: 'none',
};

const eventNameStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '12px 14px 6px',
  fontSize: 16,
  fontWeight: 800,
  color: '#26233B',
};

export function AdminNav({
  eventId,
  eventName,
  current,
  locale,
  plain = false,
  aiEvents,
}: {
  eventId?: string;
  /** イベント内の画面で、メニューの見出しとしてそのイベント名を出す。 */
  eventName?: string;
  current: string;
  locale: Locale;
  /** サイドバー内ではカード枠なしにする（AdminShell が指定）。 */
  plain?: boolean;
  /** 主催者トップ（eventId なし）でのみ使う、AI連携への導線の対象イベント。 */
  aiEvents?: Array<{ id: string; name: string }>;
}) {
  const items: Array<{
    key: string;
    href: string;
    label: string;
    icon: ReactNode;
  }> = eventId
    ? [
        { key: 'ダッシュボード', href: `/event-admin/${eventId}`, label: adminText(locale, 'navDashboard'), icon: dashboardIcon },
        // AI連携は番号なしでダッシュボードの直下に置く（初詣と同形）。
        { key: 'AI連携', href: `/event-admin/${eventId}/ai`, label: adminText(locale, 'navAiSettings'), icon: aiIcon },
        { key: '①', href: `/event-admin/${eventId}/timetable`, label: adminText(locale, 'navTimetable'), icon: scheduleIcon },
        { key: '②', href: `/event-admin/${eventId}/push`, label: adminText(locale, 'navPush'), icon: pushIcon },
        { key: '③', href: `/event-admin/${eventId}/schedule`, label: adminText(locale, 'navSchedule'), icon: scheduleIcon },
        { key: '④', href: `/event-admin/${eventId}/coupons`, label: adminText(locale, 'navCoupons'), icon: couponsIcon },
        { key: '⑤', href: `/event-admin/${eventId}/settings`, label: adminText(locale, 'navConfig'), icon: gearIcon },
        { key: '⑥', href: `/event-admin/${eventId}/chat`, label: adminText(locale, 'navChat'), icon: chatIcon },
      ]
    : [
        { key: '設定', href: '/event-admin', label: adminText(locale, 'navSettings'), icon: settingsIcon },
        // AI連携はイベント単位なので、トップではイベント設定の直下に
        // 対象イベントへの行を出す（1つなら素の「AI連携」、複数なら
        // イベント名付きで1行ずつ）。ラベルは AI連携画面の見出しと
        // 同じ aiSettingsTitle を使う（navAiSettings は
        // イベント内メニュー専用）。
        ...(aiEvents ?? []).map((ev) => ({
          key: `AI設定:${ev.id}`,
          href: `/event-admin/${ev.id}/ai`,
          label:
            (aiEvents ?? []).length > 1
              ? `${adminText(locale, 'aiSettingsTitle')}（${ev.name}）`
              : adminText(locale, 'aiSettingsTitle'),
          icon: aiIcon,
        })),
      ];
  return (
    <nav style={plain ? plainNavStyle : cardNavStyle}>
      {eventId && (
        <>
          <a href="/event-admin" style={backLinkStyle}>
            ← {adminText(locale, 'eventsListTitle')}
          </a>
          {eventName && (
            <div style={eventNameStyle}>
              <span style={{ display: 'flex', color: ADMIN_VIOLET }}>{eventIcon}</span>
              {eventName}
            </div>
          )}
        </>
      )}
      {items.map((item) =>
        item.key === current ? (
          <span key={item.href} style={itemCurrentStyle} aria-current="page">
            <span style={{ display: 'flex', color: '#ffffff' }}>{item.icon}</span>
            {item.label}
          </span>
        ) : (
          <a key={item.href} href={item.href} style={itemLinkStyle}>
            <span style={{ display: 'flex', color: ADMIN_VIOLET }}>{item.icon}</span>
            {item.label}
          </a>
        ),
      )}
    </nav>
  );
}
