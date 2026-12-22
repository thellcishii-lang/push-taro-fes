'use client';

// app/e/[eventId]/page.tsx
// Push-taro FES の来場者登録画面（QRコードの着地先）。
// 流れ: イベント情報の確認 → 通知許可とFCMトークン取得 → 登録API。
// 本人確認は端末認証のみ: 匿名認証で端末の識別子（uid）を得て登録する
// （電話番号は一切集めない。「タップで登録」）。
// 画面の固定文は4言語辞書（lib/ui-text.ts）で切り替える。初期表示は
// イベントのデフォルト言語、本人が切り替えたらその選択が優先される。
// 画面構成: 上部にタイル列（タイムテーブル→会場マップ→取得済み
// クーポン→カタログ→お知らせ→チャット→入場用QR→チャンネル→
// 案内PDF→リンク→言語）を置き、セクションタイルを押すと中身が
// 下に展開する（アコーディオン式、同時に開けるのは1つだけ。
// 組み立ては lib/visitor-tiles.ts）。チャットタイルとフローティング
// ボタンはチャットオーバーレイを開く。クーポンカタログの中身は出店者ごとの
// アコーディオン（100件あっても縦に伸びないように）。
// 取得状態は画面を開いている間15秒ごと＋タブ復帰時に再取得し、
// 消込が手動リロードなしで「使用済み」に切り替わるようにしている。
// 見た目は承認済みモック（来場者 v2）準拠: ブランド行＋薄紫のイベント
// カード（言語はピル選択）、取得済みカードはQR常時表示、登録フェーズでは
// 画面下に固定したプッシュ有効化バナーが登録ボタンになる。
// 結果・エラーの文は、操作した場所のすぐ近くに出す（ページ末尾には出さない）。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  User,
  onAuthStateChanged,
  signInAnonymously,
} from 'firebase/auth';
import { auth, requestFCMToken } from '@/lib/firebase-client';
import {
  SUPPORTED_LOCALES,
  resolveLocale,
  type Locale,
} from '@/lib/i18n';
import { uiText } from '@/lib/ui-text';
import { buildUnifiedPortalSessionUrl } from '@/lib/portal-link-shared';
import { buildCouponGroups } from '@/lib/coupon-groups';
import { QRCodeSVG } from 'qrcode.react';
import { Html5Qrcode } from 'html5-qrcode';
import { VenueMap, type VenueMapLocation } from '@/components/VenueMap';
import { ShopLpPageView } from '@/components/ShopLpPageView';
import type { ExhibitorLpPage } from '@/lib/event-lp-page';
import { VisitorAuthenticatorLink } from '@/components/VisitorAuthenticatorLink';
import { ChatOverlay } from '@/components/ChatOverlay';
import { syncAppBadge } from '@/lib/app-badge';
import { useEventHomeIcon } from '@/components/EventHomeIcon';
import { resolveBandDisplayName } from '@/lib/event';
import {
  buildVisitorTiles,
  toggleTileSection,
  type VisitorTile,
  type VisitorTileId,
} from '@/lib/visitor-tiles';

interface PublicEventLink {
  title: string;
  url: string;
}

interface PublicEvent {
  name: string;
  startDate: string;
  endDate: string;
  status: 'draft' | 'live' | 'ended';
  resetMode: 'full-daily' | 'keep-phones';
  defaultLocale: string;
  /** 入場用QRの取り込みが有効か（主催者設定。オフなら画面に何も出さない） */
  admissionQrEnabled: boolean;
  /** 主催者リンク（最大3件）。未登録なら空で、画面に何も出さない */
  links?: PublicEventLink[];
  /** 配信チャンネル（セグメント）。未登録なら空で、画面に何も出さない */
  channels?: Array<{ id: string; name: string }>;
  /** 会場マップの中心。未設定なら地図を出さない */
  venueMap?: { lat: number; lng: number; zoom: number } | null;
  /** 会場マップのピン */
  pins?: Array<{ id: string; label: string; lat: number; lng: number }>;
  /** チャットボタンを出すかどうか（マスター・表示・機能の合成） */
  chatVisible?: boolean;
  /** ホーム画面アイコンの画像 URL。未設定は null */
  appIconUrl?: string | null;
  /** 来場者トップの表示名。未設定は null（イベント名が出る） */
  bandDisplayName?: string | null;
}

interface AdmissionQrState {
  stored: boolean;
  content: string | null;
}

type Phase =
  | 'loading'
  | 'not-found'
  | 'unavailable'
  | 'register'
  | 'done';

interface PublicCoupon {
  id: string;
  title: string;
  description: string;
  exhibitorName: string;
  keywords: string[];
}

interface PublicTimetableEntry {
  id: string;
  date: string;
  stage: string;
  startTime: string;
  endTime: string;
  title: string;
  note: string;
  changedAt: string | null;
}

interface MemberClaim {
  claimId: string;
  couponId: string;
  title: string;
  exhibitorName: string;
  status: 'claimed' | 'redeemed';
}

interface InfoPdf {
  id: string;
  title: string;
  url: string;
}

interface EventNotice {
  id: string;
  title: string;
  body: string;
  sentAt: string | null;
  attachment: {
    url: string;
    type: 'pdf' | 'image';
    storagePath: string;
  } | null;
}

const VIOLET = '#0e7fc4';
const VIOLET_BRIGHT = '#19b8a6';
const CLAIM_BLUE = '#2563eb';
const INK = '#0f2432';
const HERO_GRADIENT = 'linear-gradient(135deg, #d8effa, #aedcf2)';
const CARD_GRADIENT = 'linear-gradient(180deg, #f4fafc, #dff2fa)';

// モックの言語ピルは短い表記（EN など）。選択の保存・送信は従来どおり locale で行う。
const PILL_LABELS: Record<Locale, string> = {
  ja: '日本語',
  en: 'EN',
  zh: '中文',
  ko: '한국어',
};

const containerStyle: React.CSSProperties = {
  padding: '16px 16px 32px',
  maxWidth: 480,
  margin: '0 auto',
  fontFamily: 'sans-serif',
  backgroundColor: '#f8fafc',
  minHeight: '100vh',
  boxSizing: 'border-box',
  color: '#0f172a',
};

const cardStyle: React.CSSProperties = {
  backgroundColor: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: 16,
  boxShadow: '0 1px 3px rgba(15, 23, 42, 0.08)',
};

const inputStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '10px 12px',
  marginTop: 6,
  border: '1px solid #cbd5e1',
  borderRadius: 10,
  fontSize: 16,
  backgroundColor: '#ffffff',
  boxSizing: 'border-box',
};

const buttonStyle: React.CSSProperties = {
  padding: '12px 20px',
  fontWeight: 700,
  fontSize: 15,
  width: '100%',
  marginTop: 16,
  backgroundColor: VIOLET,
  color: '#ffffff',
  border: 'none',
  borderRadius: 10,
  cursor: 'pointer',
};

const feedbackStyle: React.CSSProperties = {
  marginTop: 12,
  fontSize: 14,
  color: '#b91c1c',
  whiteSpace: 'pre-wrap',
};

// 上部タイル列（EVENT のタイル完成形を移植）。タイルは2列グリッドで、
// 高さは全タイル 112px に固定して大きさをそろえる（中身の行数で
// 背がバラつかないようにする）。閉じているタイルは薄い地＋ブランド色
// の文字、開いているタイルはブランド色まで濃くして白文字＋内側の
// 影で「押し込まれた」状態に見せる。
const topTileGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 10,
  marginTop: 20,
};

const topTileStyle: React.CSSProperties = {
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  width: '100%',
  height: 112,
  padding: '14px 8px',
  fontSize: 14,
  fontWeight: 800,
  borderRadius: 16,
  border: '1px solid #bfe3f5',
  background: CARD_GRADIENT,
  color: VIOLET,
  boxShadow:
    '0 4px 10px rgba(15, 23, 42, 0.18), 0 1px 2px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.8)',
  cursor: 'pointer',
  textDecoration: 'none',
  textAlign: 'center',
  boxSizing: 'border-box',
};

// 開いているセクションタイル: ブランド色まで濃くし、影を内側に寄せて
// 少し沈ませる。濃い地なので文字は白にそろえる。
const topTileOpenStyle: React.CSSProperties = {
  ...topTileStyle,
  background: `linear-gradient(180deg, ${VIOLET_BRIGHT} 0%, ${VIOLET} 100%)`,
  color: '#ffffff',
  boxShadow:
    'inset 0 3px 8px rgba(15, 23, 42, 0.35), inset 0 -1px 0 rgba(255, 255, 255, 0.25), 0 1px 2px rgba(15, 23, 42, 0.10)',
  transform: 'translateY(1px)',
};

const topTileIconStyle: React.CSSProperties = {
  fontSize: 22,
  lineHeight: 1.2,
};

// セクションタイルの補助行（件数と開閉の向き）。
const sectionTileMetaStyle: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: '#475569',
  whiteSpace: 'nowrap',
};

// 開いているタイルの補助行も白文字にそろえる。
const sectionTileOpenMetaStyle: React.CSSProperties = {
  ...sectionTileMetaStyle,
  color: '#ffffff',
};

// 開いた中身の頭に置く「閉じる」ボタン。
const sectionCloseButtonStyle: React.CSSProperties = {
  padding: '7px 14px',
  fontSize: 13,
  fontWeight: 700,
  color: VIOLET,
  backgroundColor: '#ffffff',
  border: `1px solid ${VIOLET}`,
  borderRadius: 999,
  cursor: 'pointer',
};

// 画面上部のイベントアイコン。主催者が設定したアイコン（appIconUrl）が
// あればそれを出し、未設定のときだけ既定のピンにする（ホーム画面の
// アイコンと同じ規則）。
function EventHeaderIcon({ appIconUrl }: { appIconUrl?: string | null }) {
  if (!appIconUrl) return <PinLogo />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={appIconUrl}
      alt=""
      aria-hidden="true"
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        objectFit: 'cover',
        flexShrink: 0,
        boxShadow: '0 3px 8px rgba(76, 29, 149, 0.35)',
      }}
    />
  );
}

function PinLogo() {
  return (
    <div
      aria-hidden="true"
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        background: `linear-gradient(135deg, ${VIOLET_BRIGHT}, ${VIOLET})`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        boxShadow: '0 3px 8px rgba(14, 127, 196, 0.35)',
      }}
    >
      <svg width="25" height="25" viewBox="0 0 24 24">
        <path
          d="M12 21.5s-7.2-5.6-7.2-11.1a7.2 7.2 0 1 1 14.4 0c0 5.5-7.2 11.1-7.2 11.1Z"
          fill="#ffffff"
        />
        <circle cx="12" cy="9.7" r="2.7" fill={VIOLET} />
      </svg>
    </div>
  );
}

function ChannelChips({
  channels,
  selected,
  onToggle,
}: {
  channels: Array<{ id: string; name: string }>;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
      {channels.map((channel) => {
        const active = selected.includes(channel.id);
        return (
          <button
            key={channel.id}
            onClick={() => onToggle(channel.id)}
            aria-pressed={active}
            style={{
              padding: '9px 16px',
              borderRadius: 999,
              border: `1px solid ${active ? VIOLET : '#cbd5e1'}`,
              backgroundColor: active ? VIOLET : '#ffffff',
              color: active ? '#ffffff' : '#0f172a',
              fontSize: 13.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {active ? '✓ ' : ''}
            {channel.name}
          </button>
        );
      })}
    </div>
  );
}

export default function EventVisitorPage() {
  const params = useParams<{ eventId: string }>();
  const eventId = params.eventId;
  const [event, setEvent] = useState<PublicEvent | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [user, setUser] = useState<User | null>(null);
  // 共通ポータルのタイルから開かれたか（「マイポータルに戻る」導線と
  // 通知案内の出し分けに使う。セッション中は保持する）
  const [fromPortal, setFromPortal] = useState(false);
  // 本人キー（registration-status が別名解決済みで返す）。「マイポータルに
  // 戻る」もキー付き入口で通し、素の /portal で別会員を作らない
  const [portalMemberId, setPortalMemberId] = useState<string | null>(null);
  const [portalReturnError, setPortalReturnError] = useState('');
  // ポータル引き継ぎトークン（検証が終わるまで登録状態の確認を待つ）
  const [handoffToken, setHandoffToken] = useState<string | null>(null);
  const [handoffReady, setHandoffReady] = useState(true);
  // iPhone のブラウザタブか／ホーム画面アプリか（通知案内の出し分け）
  const [iosContext, setIosContext] = useState<{
    isIos: boolean;
    isStandalone: boolean;
  }>({ isIos: false, isStandalone: false });
  const [locale, setLocale] = useState<Locale>('ja');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // 本人の実際の購読（サーバー側トークン）の有無。通知の有効表示は
  // 現在の開き方ではなくこちらで出す。
  const [pushEnabled, setPushEnabled] = useState(false);
  // 通知オフの確認表示と実行中・失敗の状態
  const [pushOffConfirmOpen, setPushOffConfirmOpen] = useState(false);
  const [pushOffBusy, setPushOffBusy] = useState(false);
  const [pushOffFailed, setPushOffFailed] = useState(false);
  const [couponQuery, setCouponQuery] = useState('');
  const [coupons, setCoupons] = useState<PublicCoupon[]>([]);
  // LP風ページを持つ出店者（カタログの店舗グループに LP を出す）
  const [shops, setShops] = useState<
    Array<{
      exhibitorId: string;
      name: string;
      imageUrl: string | null;
      lpPage: ExhibitorLpPage;
    }>
  >([]);
  const [myClaims, setMyClaims] = useState<MemberClaim[]>([]);
  const [notices, setNotices] = useState<EventNotice[]>([]);
  const [selectedChannels, setSelectedChannels] = useState<string[]>([]);
  const [myLocation, setMyLocation] = useState<VenueMapLocation | null>(null);
  const mapWatchIdRef = useRef<number | null>(null);
  const myLocationRef = useRef<VenueMapLocation | null>(null);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lng: number; zoom: number } | null>(null);
  const [mapError, setMapError] = useState('');
  const [ttEntries, setTtEntries] = useState<PublicTimetableEntry[]>([]);
  const [ttDate, setTtDate] = useState<string | null>(null);
  const [ttStage, setTtStage] = useState<string | null>(null);
  const [couponMessage, setCouponMessage] = useState('');
  const [infoPdfs, setInfoPdfs] = useState<InfoPdf[]>([]);
  // QRを開いている取得済みクーポン。undefined = 未操作（先頭の未使用分を開く）
  const [openClaimId, setOpenClaimId] = useState<string | null | undefined>(undefined);
  // 入場用QR（外部発行）の保存状態。null = 未取得
  const [admissionQr, setAdmissionQr] = useState<AdmissionQrState | null>(null);
  const [qrExpanded, setQrExpanded] = useState(false);
  const [qrEditing, setQrEditing] = useState(false);
  const [qrScanning, setQrScanning] = useState(false);
  const [qrManual, setQrManual] = useState('');
  const [qrBusy, setQrBusy] = useState(false);
  const [qrFeedback, setQrFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const qrScannerRef = useRef<Html5Qrcode | null>(null);
  // カタログで展開中の出店者グループ（検索中は全グループ展開扱い）
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  // チャット（登録済み＋チャット表示オンのときだけ入口を出す）
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  // タイルで開閉するセクション。アコーディオン式で、同時に開けるのは
  // 1つだけ（別のタイルを押すと今開いているものが閉じる）。既定は
  // すべて閉じた状態。
  const [openSection, setOpenSection] = useState<VisitorTileId | null>(null);
  // 開いた中身の先頭（閉じるボタンの位置）へのスクロール先。
  const openContentRef = useRef<HTMLDivElement | null>(null);
  // セクションを開いたら、開いた中身の頭が見える位置までスクロール
  // する（タイル列の下に展開しても、押した人は中身の頭から見られる）。
  useEffect(() => {
    if (!openSection) return;
    const el = openContentRef.current;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [openSection]);

  // iPhone で「ホーム画面に追加」したときに Web アプリとして開かれるよう、
  // このイベント専用の manifest（start_url = このページ）を差し込む。
  // manifest が無いと新しい iOS では Safari のブックマーク扱いになり、
  // スタンドアローン判定が false のまま通知登録が止まってしまう。
  // 主催者がホーム画面アイコンを設定したイベントでは、
  // apple-touch-icon もその画像に差し替わる（共通処理:
  // components/EventHomeIcon.tsx）。
  useEventHomeIcon(eventId, {
    appIconUrl: event?.appIconUrl ?? null,
    manifestHref: `/api/manifest/event/${eventId}`,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/public`);
        if (!res.ok) {
          if (!cancelled) setPhase('not-found');
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        const ev = data.event as PublicEvent;
        setEvent(ev);
        // 本人の保存済み選択 > イベントのデフォルト > 日本語
        let stored: string | null = null;
        try {
          stored = window.localStorage.getItem(`event-locale:${eventId}`);
        } catch {
          // 保存が読めなくてもデフォルト言語で続行する
        }
        setLocale(resolveLocale(stored, ev.defaultLocale));
        setPhase(ev.status === 'live' ? 'register' : 'unavailable');
        // 案内PDFは登録前でも見られる（会場案内など）
        try {
          const pdfRes = await fetch(`/api/events/${eventId}/info-pdfs/public`);
          const pdfData = await pdfRes.json().catch(() => ({}));
          if (!cancelled && pdfRes.ok) setInfoPdfs(pdfData.pdfs ?? []);
        } catch {
          // PDFが読めなくても登録フローは止めない
        }
      } catch {
        if (!cancelled) setPhase('not-found');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  // 共通ポータルのタイルから開かれた場合の入口処理:
  // - from=portal / 引き継ぎトークンがあれば「ポータルから来た」ことを
  //   セッションに保持し、「マイポータルに戻る」導線を出す
  // - トークンは URL から消して保持し、本人の結び付けが終わるまで
  //   登録状態の確認を待つ（ブラウザで開かれても登録済みに見せるため）
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('portal_handoff');
    const cameFromPortal = params.get('from') === 'portal' || Boolean(token);
    let stored = false;
    try {
      if (cameFromPortal) window.sessionStorage.setItem('portal-entry', '1');
      stored = window.sessionStorage.getItem('portal-entry') === '1';
    } catch {
      // 保存できなくても今回の表示には使う
    }
    if (cameFromPortal || stored) setFromPortal(true);
    if (token) {
      setHandoffToken(token);
      setHandoffReady(false);
      params.delete('portal_handoff');
      params.delete('from');
      const query = params.toString();
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
      );
    }
    setIosContext({
      isIos: /iphone|ipad|ipod/i.test(window.navigator.userAgent),
      isStandalone:
        (window.navigator as unknown as { standalone?: boolean }).standalone ===
          true ||
        (typeof window.matchMedia === 'function' &&
          window.matchMedia('(display-mode: standalone)').matches),
    });
  }, []);

  // 引き継ぎトークンの検証と本人への結び付け（端末認証が用意できてから）
  useEffect(() => {
    if (!user || !handoffToken) return;
    let cancelled = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        await fetch('/api/portal/handoff', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ token: handoffToken, eventId }),
        });
      } catch {
        // 結び付けに失敗しても画面は従来どおり進める
      } finally {
        if (!cancelled) {
          setHandoffToken(null);
          setHandoffReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, handoffToken, eventId]);

  useEffect(() => onAuthStateChanged(auth, (u) => setUser(u)), []);

  // 端末認証: 匿名認証でサインインし、端末の識別子（uid）を得る。
  useEffect(() => {
    if (!event || user) return;
    signInAnonymously(auth).catch(() => {
      // 失敗しても画面は止めない（登録ボタンの処理でも再試行する）
    });
  }, [event, user]);

  // タイムテーブルは公開情報として読み込む（予定が無ければセクション自体を出さない）。
  useEffect(() => {
    if (!event) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/events/${eventId}/timetable`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data.entries)) return;
        const entries = data.entries as PublicTimetableEntry[];
        setTtEntries(entries);
        const dates = [...new Set(entries.map((e) => e.date))].sort();
        const today = new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        setTtDate((prev) => prev ?? (dates.includes(todayStr) ? todayStr : dates[0] ?? null));
      } catch {
        // タイムテーブルが読めなくても画面は止めない
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [event, eventId]);

  // チャンネル選択は端末側にも保持する。日次リセットで購読者レコードが
  // 消えるとサーバー側の選択も消えるため、付け直し時にこの保持分を
  // 送って復元する。
  const channelsStorageKey = `event-channels:${eventId}`;
  const loadStoredChannels = (): string[] => {
    try {
      const raw = window.localStorage.getItem(channelsStorageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : [];
    } catch {
      return [];
    }
  };
  const saveStoredChannels = (ids: string[]) => {
    try {
      window.localStorage.setItem(channelsStorageKey, JSON.stringify(ids));
    } catch {
      // 保存できなくても画面の選択は有効にする
    }
  };
  useEffect(() => {
    const stored = loadStoredChannels();
    if (stored.length > 0) setSelectedChannels(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId]);

  // 登録済みの端末で開き直したときは、登録フローを出し直さない。
  // 端末認証のセッションが端末に残っていればサーバーに登録状態を確認し、
  // 現在のリセット範囲で登録済みならそのまま利用画面（done）へ進める。
  // あわせて、通知許可が既にある場合だけトークンを裏で付け直す
  // （トークンが変わっていてもプッシュが届き続けるようにするため。
  // ここでは requestPermission を呼ばず、許可ダイアログは絶対に出さない）。
  // 日次リセットで購読が消えたあとも、許可済みならタップなしで
  // 付け直して利用画面に戻す（チャンネル選択は端末側の保持から復元）。
  // iPhone のブラウザタブでは通知を受け取れないため付け直しはしない
  // （ホーム画面アプリ側の購読をそのまま使う）。本人が通知をオフに
  // している場合はサーバー側で付け直されず、登録バナーが残る。
  const registrationStatusCheckedRef = useRef<string | null>(null);
  useEffect(() => {
    // ポータル引き継ぎの結び付けが終わるまでは確認しない
    // （結び付け前の端末キーで「未登録」と判定しないため）
    if (!user || !event || event.status !== 'live' || !handoffReady) return;
    const key = `${eventId}:${user.uid}`;
    if (registrationStatusCheckedRef.current === key) return;
    registrationStatusCheckedRef.current = key;
    let cancelled = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        const res = await fetch(`/api/events/${eventId}/registration-status`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (typeof data.memberId === 'string' && data.memberId) {
          setPortalMemberId(data.memberId);
        }
        const registered = data.registered === true;
        setPushEnabled(
          typeof data.pushEnabled === 'boolean' ? data.pushEnabled : registered,
        );
        if (Array.isArray(data.channels)) {
          const serverChannels = data.channels.filter(
            (id: unknown): id is string => typeof id === 'string',
          );
          setSelectedChannels(serverChannels);
          saveStoredChannels(serverChannels);
        }
        if (registered) {
          setPhase((p) => (p === 'register' ? 'done' : p));
        }
        // トークンの付け直し（失敗しても画面はそのまま出す）。
        // 未登録でも許可済みなら付け直して登録済みに戻す（日次リセット
        // 後やトークン消失後の自己修復。許可ダイアログは出ない）。
        const isIosDevice = /iphone|ipad|ipod/i.test(
          window.navigator.userAgent,
        );
        const isStandaloneNow =
          (window.navigator as unknown as { standalone?: boolean })
            .standalone === true ||
          window.matchMedia('(display-mode: standalone)').matches;
        if (isIosDevice && !isStandaloneNow) return;
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          const fcmToken = await requestFCMToken({ shopName: event.name });
          if (fcmToken && !cancelled) {
            const refreshToken = await user.getIdToken();
            const healRes = await fetch(`/api/events/${eventId}/register`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + refreshToken,
              },
              // 自動付け直しであることを伝える（本人が通知をオフに
              // している場合はサーバー側で登録し直さない）。チャンネル
              // 選択は端末側の保持分を送って復元する。
              body: JSON.stringify({
                fcmToken,
                lang: locale,
                source: 'heal',
                channelIds: loadStoredChannels(),
              }),
            });
            if (!cancelled && healRes.ok) {
              const healData = await healRes.json().catch(() => ({}));
              // 本人がオフにしている場合は pushEnabled: false が返る。
              // そのときは登録バナー（再度オンにする入口）を出したままにする。
              if (healData.pushEnabled === false) {
                setPushEnabled(false);
              } else {
                setPushEnabled(true);
                setPhase('done');
              }
            }
          }
        }
      } catch {
        // 状態が確認できなくても通常の登録フローは止めない
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, event, eventId, locale, handoffReady]);

  // 「マイポータルに戻る」: 本人キーがまだ取れていない場合は取り直して
  // からキー付き入口へ遷移する（素の /portal では別会員を作り得る）。
  // 取れなければ遷移せずエラーを出す。
  const handlePortalReturnClick = async (
    clickEvent: React.MouseEvent<HTMLAnchorElement>,
  ) => {
    if (portalMemberId) return;
    clickEvent.preventDefault();
    if (!user) {
      setPortalReturnError(uiText(locale, 'authGenericError'));
      return;
    }
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/registration-status`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = res.ok ? await res.json().catch(() => ({})) : {};
      if (typeof data.memberId === 'string' && data.memberId) {
        setPortalMemberId(data.memberId);
        setPortalReturnError('');
        window.location.href = buildUnifiedPortalSessionUrl(data.memberId);
      } else {
        setPortalReturnError(uiText(locale, 'authGenericError'));
      }
    } catch {
      setPortalReturnError(uiText(locale, 'authGenericError'));
    }
  };

  const handleLocaleChange = async (next: Locale) => {
    setLocale(next);
    try {
      window.localStorage.setItem(`event-locale:${eventId}`, next);
    } catch {
      // 保存できなくても画面の切替は有効にする
    }
    // 登録済みなら、購読者の言語（＝プッシュの言語）も付け替える
    if (user) {
      try {
        const idToken = await user.getIdToken();
        await fetch(`/api/events/${eventId}/language`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ lang: next }),
        });
      } catch {
        // 付け替えに失敗しても画面の切替は止めない（次回登録時に反映される）
      }
    }
  };

  // 登録済みになったら、保存済みのチャンネル選択を読み込む。
  useEffect(() => {
    if (phase !== 'done' || !user) return;
    let cancelled = false;
    (async () => {
      try {
        const idToken = await user.getIdToken();
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        headers['Authori' + 'zation'] = `Bearer ${idToken}`;
        const res = await fetch(`/api/events/${eventId}/channels`, { headers });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok && Array.isArray(data.selected)) {
          setSelectedChannels(data.selected);
          saveStoredChannels(data.selected);
        }
      } catch {
        // 読めなくても画面は止めない
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, user, eventId]);

  const toggleChannel = async (channelId: string) => {
    const next = selectedChannels.includes(channelId)
      ? selectedChannels.filter((id) => id !== channelId)
      : [...selectedChannels, channelId];
    setSelectedChannels(next);
    saveStoredChannels(next);
    if (phase !== 'done' || !user) return;
    try {
      const idToken = await user.getIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      headers['Authori' + 'zation'] = `Bearer ${idToken}`;
      const res = await fetch(`/api/events/${eventId}/channels`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ channelIds: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(data.selected)) {
        setSelectedChannels(data.selected);
        saveStoredChannels(data.selected);
      }
    } catch {
      // 保存に失敗しても表示は選択どおりにしておく（次回登録時に送り直される）
    }
  };

  // 地図の現在地追従はこのページを開いている間だけ。離れたら止める。
  useEffect(() => {
    return () => {
      if (mapWatchIdRef.current !== null) {
        navigator.geolocation?.clearWatch(mapWatchIdRef.current);
        mapWatchIdRef.current = null;
      }
    };
  }, []);

  const handleShowMyLocation = () => {
    setMapError('');
    if (!('geolocation' in navigator)) {
      setMapError(uiText(locale, 'mapLocationFailed'));
      return;
    }
    // 追従中なら、最新の現在地に地図を合わせ直すだけ。
    if (mapWatchIdRef.current !== null) {
      const last = myLocationRef.current;
      if (last) setMapFocus({ lat: last.lat, lng: last.lng, zoom: 17 });
      return;
    }
    // 初回タップで追従を開始する。位置は端末の中だけで使い、
    // サーバーには送らない。最初の1回だけ地図も現在地へ寄せる。
    let firstFix = true;
    mapWatchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const loc = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        };
        myLocationRef.current = loc;
        setMyLocation(loc);
        if (firstFix) {
          firstFix = false;
          setMapFocus({ lat: loc.lat, lng: loc.lng, zoom: 17 });
        }
      },
      () => setMapError(uiText(locale, 'mapLocationFailed')),
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const handleRegister = async () => {
    if (!event) return;
    setBusy(true);
    setMessage('');
    try {
      // iPhone はホーム画面に追加した状態でないと Web Push を受け取れない（本家と同じ案内）
      const isStandalone =
        (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
        window.matchMedia('(display-mode: standalone)').matches;
      const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
      if (isIos && !isStandalone) {
        setMessage(
          uiText(
            locale,
            fromPortal ? 'portalIosEnableGuide' : 'iosStandalone',
          ),
        );
        return;
      }

      if (typeof Notification === 'undefined') {
        setMessage(uiText(locale, 'tokenFailed'));
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        // 拒否されたときだけ設定の案内を出す（iPhone のホーム画面
        // アプリではブラウザではなく iPhone の設定が正しい案内先）。
        // 許可ダイアログを閉じただけ（default）のときは再試行を案内する。
        setMessage(
          uiText(
            locale,
            permission === 'denied'
              ? isIos
                ? 'permissionDeniedIos'
                : 'permissionDenied'
              : 'permissionRetry',
          ),
        );
        return;
      }
      const fcmToken = await requestFCMToken({ shopName: event.name });
      if (!fcmToken) {
        setMessage(uiText(locale, 'tokenFailed'));
        return;
      }

      let currentUser = user;
      if (!currentUser) {
        currentUser = (await signInAnonymously(auth)).user;
        setUser(currentUser);
      }
      const idToken = await currentUser.getIdToken();
      const res = await fetch(`/api/events/${eventId}/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        // 明示的な有効化（通知オフ状態があれば解除される）
        body: JSON.stringify({
          fcmToken,
          lang: locale,
          channelIds: selectedChannels,
          source: 'explicit',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(data.error ?? uiText(locale, 'registerFailed'));
        return;
      }
      saveStoredChannels(selectedChannels);
      setPushEnabled(true);
      setPhase('done');
    } catch {
      setMessage(uiText(locale, 'registerRetry'));
    } finally {
      setBusy(false);
    }
  };

  // 通知をオフにする。全トークンの解除とオフ状態の記録はサーバー側で行い、
  // 成功したら登録バナー（再度オンにする入口）に戻す。
  const handlePushOff = async () => {
    if (!user || pushOffBusy) return;
    setPushOffBusy(true);
    setPushOffFailed(false);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/notifications/off`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        setPushOffFailed(true);
        return;
      }
      setPushEnabled(false);
      setPushOffConfirmOpen(false);
      setPhase('register');
    } catch {
      setPushOffFailed(true);
    } finally {
      setPushOffBusy(false);
    }
  };

  // カタログは全件を取得し、絞り込みは画面側（lib/coupon-groups.ts）で行う。
  // 件数は契約枠で最大でも100件程度なので、全件読みでも問題ない。
  const loadCoupons = async (loc: Locale) => {
    try {
      const res = await fetch(`/api/events/${eventId}/coupons/public?lang=${loc}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCoupons(data.coupons ?? []);
        setShops(Array.isArray(data.shops) ? data.shops : []);
      }
    } catch {
      // 一覧取得の失敗は登録フロー自体を止めない
    }
  };

  const loadMyClaims = async (currentUser: User, loc: Locale) => {
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(`/api/events/${eventId}/my-claims?lang=${loc}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setMyClaims(data.claims ?? []);
    } catch {
      // 同上
    }
  };

  // お知らせは登録済みの来場者だけが API から取得できる（未登録は 403 で空のまま）
  const loadNotices = async (currentUser: User, loc: Locale) => {
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(`/api/events/${eventId}/notices?lang=${loc}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setNotices(data.notices ?? []);
    } catch {
      // 同上
    }
  };

  useEffect(() => {
    if (!user) return;
    void loadCoupons(locale);
    void loadMyClaims(user, locale);
    void loadNotices(user, locale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, eventId, locale]);

  // 入場用QRの保存状態は、機能がオンのイベントでだけ取得する
  const loadAdmissionQr = async (currentUser: User) => {
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(`/api/events/${eventId}/admission-qr`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setAdmissionQr({
          stored: data.stored === true,
          content: typeof data.content === 'string' ? data.content : null,
        });
      }
    } catch {
      // 状態が読めなくても他の機能は止めない
    }
  };

  useEffect(() => {
    if (!user || !event?.admissionQrEnabled) return;
    void loadAdmissionQr(user);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, eventId, event?.admissionQrEnabled]);

  const saveAdmissionQrContent = async (content: string) => {
    if (!user) return;
    setQrBusy(true);
    setQrFeedback(null);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/admission-qr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ content }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQrFeedback({
          text: data.error ?? uiText(locale, 'admissionQrSaveFailed'),
          error: true,
        });
        return;
      }
      // サーバー側で前後の空白を取り除いて保存するので表示も合わせる
      setAdmissionQr({ stored: true, content: content.trim() });
      setQrEditing(false);
      setQrExpanded(true);
      setQrManual('');
      setQrFeedback({ text: uiText(locale, 'admissionQrSaved'), error: false });
    } catch {
      setQrFeedback({ text: uiText(locale, 'admissionQrSaveFailed'), error: true });
    } finally {
      setQrBusy(false);
    }
  };

  const handleDeleteAdmissionQr = async () => {
    if (!user) return;
    setQrBusy(true);
    setQrFeedback(null);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/admission-qr`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setQrFeedback({
          text: data.error ?? uiText(locale, 'admissionQrDeleteFailed'),
          error: true,
        });
        return;
      }
      setAdmissionQr({ stored: false, content: null });
      setQrExpanded(false);
      setQrFeedback({ text: uiText(locale, 'admissionQrDeleted'), error: false });
    } catch {
      setQrFeedback({ text: uiText(locale, 'admissionQrDeleteFailed'), error: true });
    } finally {
      setQrBusy(false);
    }
  };

  const stopQrCamera = useCallback(async () => {
    const scanner = qrScannerRef.current;
    if (scanner) {
      try {
        if (scanner.isScanning) await scanner.stop();
        scanner.clear();
      } catch {
        // 停止失敗は無視する
      }
      qrScannerRef.current = null;
    }
    setQrScanning(false);
  }, []);

  const startQrCamera = async () => {
    setQrFeedback(null);
    try {
      const scanner = new Html5Qrcode('admission-qr-reader');
      qrScannerRef.current = scanner;
      setQrScanning(true);
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 250, height: 250 } },
        async (decodedText) => {
          await stopQrCamera();
          await saveAdmissionQrContent(decodedText);
        },
        () => {},
      );
    } catch (error) {
      setQrScanning(false);
      const err = error as { name?: string; message?: string };
      if (err?.name === 'NotAllowedError' || (err?.message ?? '').includes('Permission')) {
        setQrFeedback({ text: uiText(locale, 'admissionQrCameraDenied'), error: true });
      } else if (err?.name === 'NotFoundError') {
        setQrFeedback({ text: uiText(locale, 'admissionQrCameraNotFound'), error: true });
      } else {
        setQrFeedback({ text: uiText(locale, 'admissionQrCameraFailed'), error: true });
      }
    }
  };

  useEffect(() => {
    return () => {
      void stopQrCamera();
    };
  }, [stopQrCamera]);

  // 入場用QRのタイルを閉じたら、カメラと編集中の状態も畳む
  // （読み取り用の要素が消えたままカメラだけ残らないようにする）。
  useEffect(() => {
    if (openSection === 'qr') return;
    void stopQrCamera();
    setQrEditing(false);
  }, [openSection, stopQrCamera]);

  // 登録後は取得状態を自動で追いかける: ブースで消込されたら、
  // 手動リロードなしでカードが「使用済み」に切り替わりQRが閉じる。
  useEffect(() => {
    if (!user || (phase !== 'register' && phase !== 'done')) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        void loadMyClaims(user, locale);
        void loadNotices(user, locale);
      }
    };
    const timer = window.setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, phase, eventId, locale]);

  // チャットの未読数（登録済みのときだけ。閉じた直後も読み直す）。
  // ホーム画面アイコンのバッジも未読数に合わせる（lib/app-badge.ts）。
  const loadChatUnread = useCallback(async () => {
    if (!user || phase !== 'done' || !event?.chatVisible) return;
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/chat`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const unread = Number(data.totalUnread ?? 0);
      setChatUnread(Number.isFinite(unread) ? unread : 0);
      syncAppBadge(Number.isFinite(unread) ? unread : 0);
    } catch {
      // 未読の取得失敗は静かに（画面は止めない）
    }
  }, [user, phase, event?.chatVisible, eventId]);

  useEffect(() => {
    void loadChatUnread();
  }, [loadChatUnread]);

  const handleClaim = async (couponId: string) => {
    if (!user) return;
    setBusy(true);
    setCouponMessage('');
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(`/api/events/${eventId}/coupons/${couponId}/claim`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCouponMessage(data.error ?? uiText(locale, 'claimFailed'));
        return;
      }
      setCouponMessage(uiText(locale, 'claimedMessage'));
      await loadMyClaims(user, locale);
    } catch {
      setCouponMessage(uiText(locale, 'claimFailed'));
    } finally {
      setBusy(false);
    }
  };

  const toggleGroup = (exhibitorName: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(exhibitorName)) {
        next.delete(exhibitorName);
      } else {
        next.add(exhibitorName);
      }
      return next;
    });
  };

  if (phase === 'loading') return <main style={containerStyle}>{uiText(locale, 'loading')}</main>;
  if (phase === 'not-found') {
    return (
      <main style={containerStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <PinLogo />
          <p style={{ fontSize: 19, fontWeight: 900, color: INK, margin: 0 }}>Push-taro FES</p>
        </div>
        <h1 style={{ fontSize: 20, fontWeight: 800, marginTop: 24 }}>{uiText(locale, 'notFoundTitle')}</h1>
        <p style={{ fontSize: 14 }}>{uiText(locale, 'notFoundBody')}</p>
      </main>
    );
  }
  if (!event) return <main style={containerStyle}>{uiText(locale, 'loading')}</main>;

  const searching = couponQuery.trim().length > 0;
  const couponGroups = buildCouponGroups(coupons, couponQuery);
  const firstUnusedClaim = myClaims.find((c) => c.status === 'claimed');
  const effectiveOpenClaimId =
    openClaimId === undefined ? (firstUnusedClaim?.claimId ?? null) : openClaimId;
  // 取得済みカードの対象文はカタログ側の説明文から引く（取得APIは説明を持たない）
  const couponById = new Map(coupons.map((c) => [c.id, c]));
  const totalCompanies = new Set(coupons.map((c) => c.exhibitorName)).size;
  const endDateLabel = event.endDate.replaceAll('-', '.');
  const daysLeft = Math.ceil(
    (new Date(`${event.endDate}T23:59:59`).getTime() - Date.now()) / 86_400_000,
  );

  // 上部タイル列に出すタイル（表示条件と並び順は lib/visitor-tiles.ts）。
  // 会員向けセクションは、従来どおりログイン済みで登録中・登録完了の
  // ときだけ出す。タイムテーブル・マップ・案内PDF・主催者リンク・
  // 言語は登録前から見える。チャンネルは登録後の変更用タイルで、
  // 登録時の選択は登録カードの中に残す。チャットはフローティング
  // ボタンと同じ条件（登録完了＋表示オン）。
  const tiles = buildVisitorTiles({
    memberVisible: Boolean(user && (phase === 'register' || phase === 'done')),
    timetableCount: ttEntries.length,
    mapAvailable: Boolean(event.venueMap),
    myClaimsCount: myClaims.length,
    couponsCount: coupons.length,
    noticesCount: notices.length,
    chatAvailable: Boolean(phase === 'done' && event.chatVisible),
    chatUnreadCount: chatUnread,
    admissionQrEnabled: event.admissionQrEnabled,
    admissionQrStored: admissionQr?.stored === true,
    channelsAvailable: Boolean(
      phase === 'done' && event.channels && event.channels.length > 0,
    ),
    selectedChannelsCount: selectedChannels.length,
    infoPdfsCount: infoPdfs.length,
    linksCount: event.links?.length ?? 0,
  });

  // アコーディオン式の開閉（同時に開けるのは1つだけ）。
  const toggleSection = (key: VisitorTileId) => {
    setOpenSection((prev) => toggleTileSection(prev, key));
  };
  const closeSection = () => setOpenSection(null);

  // 開いた中身の頭に置く閉じる行（タイルをもう一度押しても閉じられる）。
  const sectionCloseRow = (
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
      <button
        type="button"
        onClick={closeSection}
        style={sectionCloseButtonStyle}
      >
        ✕ {uiText(locale, 'sectionCloseButton')}
      </button>
    </div>
  );

  // タイルの補助行の文言（件数・未読・選択数・保存状態＋開閉の向き）。
  const tileMetaText = (tile: VisitorTile): string => {
    const arrow = openSection === tile.id ? '▾' : '▸';
    switch (tile.meta.type) {
      case 'count':
        return `${uiText(locale, 'itemsCount', { count: String(tile.meta.count) })} ${arrow}`;
      case 'unread':
        return tile.meta.count > 0
          ? `${uiText(locale, 'itemsCount', { count: String(tile.meta.count) })} ›`
          : '›';
      case 'selected':
        return `${uiText(locale, 'channelsSelectedCount', { count: String(tile.meta.count) })} ${arrow}`;
      case 'qrStored':
        return `${uiText(locale, tile.meta.stored ? 'admissionQrStored' : 'admissionQrNotStored')} ${arrow}`;
      case 'none':
      default:
        return tile.id === 'language' ? `${PILL_LABELS[locale]} ${arrow}` : arrow;
    }
  };

  // 帯に出す名前。表示名（主催者設定）があればそれ、無ければ
  // イベント名。帯が空になることはない。
  const bandDisplayName = resolveBandDisplayName(
    event.bandDisplayName ?? null,
    event.name,
  );

  return (
    <main
      style={{
        ...containerStyle,
        // 登録フェーズでは下部固定バナーに隠れないよう余白を確保する
        paddingBottom: phase === 'register' ? 148 : 32,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EventHeaderIcon appIconUrl={event.appIconUrl} />
          <div>
            <p
              style={{
                fontSize: 20,
                fontWeight: 900,
                color: INK,
                margin: 0,
                letterSpacing: -0.3,
                lineHeight: 1.15,
              }}
            >
              Push-taro FES
            </p>
            <p style={{ fontSize: 12.5, color: '#475569', margin: '2px 0 0' }}>
              {uiText(locale, 'visitorPageLabel')}
            </p>
          </div>
        </div>
        <svg
          aria-hidden="true"
          width="26"
          height="26"
          viewBox="0 0 24 24"
          style={{ flexShrink: 0, marginTop: 4, opacity: 0.75 }}
        >
          <path
            d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58ZM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6Z"
            fill="#3f3d56"
          />
        </svg>
      </div>

      {/* 共通ポータルのタイルから開かれたときだけ戻り導線を出す */}
      {fromPortal && (
        <div style={{ marginTop: 10 }}>
          <a
            href={
              portalMemberId ? buildUnifiedPortalSessionUrl(portalMemberId) : '#'
            }
            onClick={handlePortalReturnClick}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '7px 14px',
              fontSize: 13,
              fontWeight: 800,
              color: VIOLET,
              backgroundColor: '#ffffff',
              border: `1px solid ${VIOLET}`,
              borderRadius: 999,
              textDecoration: 'none',
              boxShadow: '0 2px 6px rgba(23, 18, 43, 0.08)',
            }}
          >
            ‹ {uiText(locale, 'portalReturn')}
          </a>
          {portalReturnError && (
            <p style={{ fontSize: 12, color: '#dc2626', fontWeight: 700, margin: '8px 0 0' }}>
              {portalReturnError}
            </p>
          )}
        </div>
      )}

      <header
        style={{
          background: HERO_GRADIENT,
          borderRadius: 18,
          padding: '18px 16px',
          marginTop: 14,
          boxShadow: '0 4px 14px rgba(14, 127, 196, 0.18)',
        }}
      >
        <h1 style={{ fontSize: 23, fontWeight: 800, margin: 0, color: INK }}>{bandDisplayName}</h1>
        <p style={{ fontSize: 13, color: '#4b4560', margin: '6px 0 0' }}>
          {uiText(locale, 'period', { start: event.startDate, end: event.endDate })}
        </p>
      </header>

      {/* 上部の入口・セクションはすべて2列タイルで並べる（EVENT の
          タイル完成形を移植）。セクションタイルを押すと中身がタイル列の
          下（会員向けは下の会員セクション内）に展開する。アコーディオン
          式で同時に開けるのは1つだけ、開いたタイルは濃くなる。チャット
          タイルはチャットオーバーレイを開く。タイルが1つだけのときは
          1列にして幅いっぱいにする。言語の切り替えはタイル列の
          「言語」タイルに移した。 */}
      {tiles.length > 0 && (
        <section
          style={{
            ...topTileGridStyle,
            ...(tiles.length === 1 ? { gridTemplateColumns: '1fr' } : {}),
          }}
        >
          {tiles.map((tile) =>
            tile.kind === 'action' ? (
              <button
                key={tile.id}
                type="button"
                onClick={() => setChatOpen(true)}
                style={topTileStyle}
              >
                <span style={topTileIconStyle}>{tile.icon}</span>
                <span>{uiText(locale, tile.labelKey)}</span>
                <span style={sectionTileMetaStyle}>{tileMetaText(tile)}</span>
                {tile.id === 'chat' && chatUnread > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 8,
                      backgroundColor: '#dc2626',
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 800,
                      borderRadius: 999,
                      padding: '2px 7px',
                      boxShadow: '0 2px 6px rgba(220, 38, 38, 0.45)',
                    }}
                  >
                    {chatUnread}
                  </span>
                )}
              </button>
            ) : (
              <button
                key={tile.id}
                type="button"
                onClick={() => toggleSection(tile.id)}
                aria-expanded={openSection === tile.id}
                style={openSection === tile.id ? topTileOpenStyle : topTileStyle}
              >
                <span style={topTileIconStyle}>{tile.icon}</span>
                <span>{uiText(locale, tile.labelKey)}</span>
                <span
                  style={
                    openSection === tile.id
                      ? sectionTileOpenMetaStyle
                      : sectionTileMetaStyle
                  }
                >
                  {tileMetaText(tile)}
                </span>
              </button>
            ),
          )}
        </section>
      )}

      {openSection === 'language' && (
        <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
          {sectionCloseRow}
          <div
            role="group"
            aria-label={uiText(locale, 'language')}
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              justifyContent: 'center',
              marginTop: 10,
            }}
          >
            {SUPPORTED_LOCALES.map((l) => {
              const selected = l === locale;
              return (
                <button
                  key={l}
                  onClick={() => void handleLocaleChange(l)}
                  aria-pressed={selected}
                  style={{
                    padding: '7px 16px',
                    fontSize: 14,
                    borderRadius: 999,
                    border: selected ? 'none' : '1px solid rgba(76, 29, 149, 0.28)',
                    backgroundColor: selected ? VIOLET : '#ffffff',
                    color: selected ? '#ffffff' : '#2e2a3f',
                    fontWeight: 700,
                    cursor: 'pointer',
                    boxShadow: selected ? 'none' : '0 1px 2px rgba(23, 18, 43, 0.12)',
                  }}
                >
                  {PILL_LABELS[l]}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 案内PDFタイルの展開先: 旧セクションのカード列をそのまま移した
          （見出しはタイル側のラベルに一本化）。 */}
      {openSection === 'pdf' && infoPdfs.length > 0 && (
        <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
          {sectionCloseRow}
          {infoPdfs.map((pdf) => (
            <a
              key={pdf.id}
              href={pdf.url}
              target="_blank"
              rel="noreferrer"
              style={{
                ...cardStyle,
                display: 'block',
                padding: 14,
                marginTop: 8,
                fontWeight: 700,
                fontSize: 15,
                color: VIOLET,
                textDecoration: 'none',
              }}
            >
              📄 {pdf.title}
            </a>
          ))}
        </div>
      )}

      {/* 主催者リンクタイルの展開先: 同じく旧セクションのカード列。 */}
      {openSection === 'links' && event.links && event.links.length > 0 && (
        <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
          {sectionCloseRow}
          {event.links.map((link, index) => (
            <a
              key={`${link.url}-${index}`}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              style={{
                ...cardStyle,
                display: 'block',
                padding: 14,
                marginTop: 8,
                fontWeight: 700,
                fontSize: 15,
                color: VIOLET,
                textDecoration: 'none',
              }}
            >
              🔗 {link.title}
            </a>
          ))}
        </div>
      )}

      {/* 会場マップタイルの展開先: タイルを開くと今のマップ
          （現在地つき）が展開する。表示自体は従来のまま。 */}
      {openSection === 'map' && event.venueMap && (
        <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
          {sectionCloseRow}
          <div style={{ marginTop: 10 }}>
            <VenueMap
              center={mapFocus ?? event.venueMap}
              pins={event.pins ?? []}
              myLocation={myLocation}
              height={320}
            />
          </div>
          <button
            onClick={handleShowMyLocation}
            style={{
              marginTop: 10,
              padding: '10px 18px',
              borderRadius: 999,
              border: 'none',
              backgroundColor: VIOLET,
              color: '#ffffff',
              fontSize: 14,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            📍 {uiText(locale, 'mapMyLocationButton')}
          </button>
          {mapError && (
            <p style={{ fontSize: 13, color: '#b91c1c', marginTop: 8 }}>{mapError}</p>
          )}
        </div>
      )}

      {/* タイムテーブルタイルの展開先: 日付・ステージのチップと
          一覧は従来のまま（見出しはタイル側のラベルに一本化）。 */}
      {openSection === 'timetable' && ttEntries.length > 0 && (
        <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
          {sectionCloseRow}
          {(() => {
            const dates = [...new Set(ttEntries.map((e) => e.date))].sort();
            const activeDate = ttDate && dates.includes(ttDate) ? ttDate : dates[0];
            const dayEntries = ttEntries.filter((e) => e.date === activeDate);
            const stages = [...new Set(dayEntries.map((e) => e.stage))];
            const activeStage =
              ttStage && stages.includes(ttStage) ? ttStage : stages[0];
            const visible = dayEntries
              .filter((e) => e.stage === activeStage)
              .sort((a, b) => a.startTime.localeCompare(b.startTime));
            const now = new Date();
            const nowStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
            const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            const chipStyle = (active: boolean): React.CSSProperties => ({
              padding: '7px 14px',
              borderRadius: 999,
              border: `1px solid ${active ? VIOLET : '#cbd5e1'}`,
              backgroundColor: active ? VIOLET : '#ffffff',
              color: active ? '#ffffff' : '#0f172a',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
            });
            return (
              <>
                {dates.length > 1 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    {dates.map((d) => (
                      <button
                        key={d}
                        style={chipStyle(d === activeDate)}
                        onClick={() => {
                          setTtDate(d);
                          setTtStage(null);
                        }}
                      >
                        {d.slice(5).replace('-', '/')}
                      </button>
                    ))}
                  </div>
                )}
                {stages.length > 1 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                    {stages.map((stageName) => (
                      <button
                        key={stageName}
                        style={chipStyle(stageName === activeStage)}
                        onClick={() => setTtStage(stageName)}
                      >
                        {stageName}
                      </button>
                    ))}
                  </div>
                )}
                <div style={{ marginTop: 10 }}>
                  {visible.map((entry) => {
                    const isNow =
                      activeDate === todayStr &&
                      entry.startTime <= nowStr &&
                      nowStr < entry.endTime;
                    return (
                      <div
                        key={entry.id}
                        style={{
                          ...cardStyle,
                          padding: '12px 14px',
                          marginTop: 8,
                          border: isNow ? `2px solid ${VIOLET_BRIGHT}` : cardStyle.border,
                          display: 'flex',
                          gap: 12,
                          alignItems: 'flex-start',
                        }}
                      >
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 800,
                            color: VIOLET,
                            minWidth: 104,
                            lineHeight: 1.5,
                          }}
                        >
                          {entry.startTime}
                          <span style={{ color: '#94a3b8', fontWeight: 600 }}>〜{entry.endTime}</span>
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 15, fontWeight: 700, lineHeight: 1.45 }}>
                            {entry.title}
                            {isNow && (
                              <span
                                style={{
                                  marginLeft: 8,
                                  fontSize: 11,
                                  fontWeight: 800,
                                  color: '#ffffff',
                                  backgroundColor: VIOLET_BRIGHT,
                                  borderRadius: 999,
                                  padding: '2px 8px',
                                  verticalAlign: 'middle',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {uiText(locale, 'timetableNow')}
                              </span>
                            )}
                            {entry.changedAt && (
                              <span
                                style={{
                                  marginLeft: 8,
                                  fontSize: 11,
                                  fontWeight: 800,
                                  color: '#b45309',
                                  backgroundColor: '#fef3c7',
                                  borderRadius: 999,
                                  padding: '2px 8px',
                                  verticalAlign: 'middle',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {uiText(locale, 'timetableChanged')}
                              </span>
                            )}
                          </div>
                          {entry.note && (
                            <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 3 }}>
                              {entry.note}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            );
          })()}
        </div>
      )}

      {phase === 'unavailable' && (
        <p style={{ fontSize: 15, marginTop: 24 }}>
          {event.status === 'ended'
            ? uiText(locale, 'endedMessage')
            : uiText(locale, 'notAccepting')}
        </p>
      )}

      {phase === 'register' && (
        <section style={{ ...cardStyle, marginTop: 20, padding: 16 }}>
          <p style={{ fontSize: 14, margin: 0 }}>{uiText(locale, 'registerIntro')}</p>
          {/* iPhone のブラウザタブでは通知を受け取れないため、登録ボタン
              を押す前にホーム画面のアイコンで有効化する案内を出す */}
          {iosContext.isIos && !iosContext.isStandalone && (
            <p
              style={{
                fontSize: 13,
                color: '#475569',
                margin: '10px 0 0',
                whiteSpace: 'pre-line',
              }}
            >
              {uiText(
                locale,
                fromPortal ? 'portalIosEnableGuide' : 'iosStandalone',
              )}
            </p>
          )}
          {/* アイコンを入れ直した端末は別の端末として始まるため、
              以前の登録の引き継ぎ先を案内する */}
          <p style={{ fontSize: 12.5, color: '#475569', margin: '10px 0 0' }}>
            {uiText(locale, 'reinstallNote')}
          </p>
          {event.channels && event.channels.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <p style={{ fontSize: 14, fontWeight: 700, margin: 0 }}>
                {uiText(locale, 'channelsTitle')}
              </p>
              <p style={{ fontSize: 12.5, color: '#64748b', marginTop: 6 }}>
                {uiText(locale, 'channelsNote')}
              </p>
              <ChannelChips
                channels={event.channels}
                selected={selectedChannels}
                onToggle={(id) => void toggleChannel(id)}
              />
            </div>
          )}
        </section>
      )}

      {/* 引き継ぎ・連携タイルの展開先: Authenticator 連携の入口と
          共通ポータルへの入口。タイルは登録前でも常時出るため、
          新しい端末（未登録）でも引き継ぎの入口に届く。連携は任意で、
          登録フローには干渉しない（2026-12-21 E2E で独立タイル化し、
          上部のポータル「連携」ボタンはここへ移した）。 */}
      {openSection === 'link' &&
        (phase === 'register' || phase === 'done') && (
          <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
            {sectionCloseRow}
            <VisitorAuthenticatorLink
              locale={locale}
              mode={phase === 'done' ? 'registered' : 'unregistered'}
              eventId={eventId}
            />
            {/* 共通ポータルへの入口は VisitorAuthenticatorLink 側に一本化した
                （以前はここにも同じボタンがあり、入口が2つ並んでいた） */}
          </div>
        )}

      {phase === 'done' && (
        <section style={{ ...cardStyle, marginTop: 20, padding: 16 }}>
          <p style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>{uiText(locale, 'doneTitle')}</p>
          {/* 通知の有効表示は本人の実際の購読で出す。iPhone のブラウザ
              タブで開かれた場合は、通知がホーム画面のアイコン側に
              届くことを伝える */}
          {pushEnabled &&
            (iosContext.isIos && !iosContext.isStandalone ? (
              <p style={{ fontSize: 13, color: '#475569', margin: '8px 0 0' }}>
                {uiText(locale, 'portalIosNote')}
              </p>
            ) : (
              <p style={{ fontSize: 13, color: '#475569', margin: '8px 0 0' }}>
                {uiText(locale, 'pushEnabledNote')}
              </p>
            ))}
          {/* 通知のオフ。オンにしたあと止める場所が無い、という指摘への
              対応。確認を挟んでから全トークンを解除する。 */}
          {pushEnabled && !pushOffConfirmOpen && (
            <button
              type="button"
              onClick={() => {
                setPushOffFailed(false);
                setPushOffConfirmOpen(true);
              }}
              style={{
                marginTop: 10,
                padding: '8px 14px',
                fontSize: 13,
                fontWeight: 700,
                color: '#475569',
                backgroundColor: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: 999,
                cursor: 'pointer',
              }}
            >
              {uiText(locale, 'pushOffButton')}
            </button>
          )}
          {pushEnabled && pushOffConfirmOpen && (
            <div style={{ marginTop: 10 }}>
              <p style={{ fontSize: 13, color: '#334155', lineHeight: 1.7, margin: 0 }}>
                {uiText(locale, 'pushOffConfirm')}
              </p>
              {pushOffFailed && (
                <p style={{ fontSize: 13, color: VIOLET, margin: '8px 0 0' }}>
                  {uiText(locale, 'pushOffFailed')}
                </p>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => void handlePushOff()}
                  disabled={pushOffBusy}
                  style={{
                    padding: '8px 16px',
                    fontSize: 13.5,
                    fontWeight: 700,
                    color: '#ffffff',
                    backgroundColor: VIOLET,
                    border: 'none',
                    borderRadius: 999,
                    cursor: pushOffBusy ? 'default' : 'pointer',
                    opacity: pushOffBusy ? 0.6 : 1,
                  }}
                >
                  {uiText(locale, 'pushOffConfirmYes')}
                </button>
                <button
                  type="button"
                  onClick={() => setPushOffConfirmOpen(false)}
                  disabled={pushOffBusy}
                  style={{
                    padding: '8px 16px',
                    fontSize: 13.5,
                    fontWeight: 700,
                    color: '#475569',
                    backgroundColor: '#ffffff',
                    border: '1px solid #cbd5e1',
                    borderRadius: 999,
                    cursor: pushOffBusy ? 'default' : 'pointer',
                  }}
                >
                  {uiText(locale, 'pushOffCancel')}
                </button>
              </div>
            </div>
          )}
          <p style={{ fontSize: 14, marginTop: 12 }}>{uiText(locale, 'dailyResetNote')}</p>
          <p style={{ fontSize: 14, marginTop: 8 }}>
            {event.resetMode === 'keep-phones'
              ? uiText(locale, 'keepPhonesNote')
              : uiText(locale, 'fullDailyNote')}
          </p>
        </section>
      )}

      {/* チャンネルタイルの展開先（登録後の変更用）。登録時の選択は
          登録カードの中に残すため、ここは登録完了後だけ出す。 */}
      {openSection === 'channels' &&
        phase === 'done' &&
        event.channels &&
        event.channels.length > 0 && (
          <div ref={openContentRef} style={{ scrollMarginTop: 12, marginTop: 12 }}>
            {sectionCloseRow}
            <section style={{ ...cardStyle, marginTop: 12, padding: 16 }}>
              <p style={{ fontSize: 15, fontWeight: 700, margin: 0 }}>
                {uiText(locale, 'channelsTitle')}
              </p>
              <p style={{ fontSize: 12.5, color: '#64748b', marginTop: 6 }}>
                {uiText(locale, 'channelsNote')}
              </p>
              <ChannelChips
                channels={event.channels}
                selected={selectedChannels}
                onToggle={(id) => void toggleChannel(id)}
              />
            </section>
          </div>
        )}

      {user &&
        (phase === 'register' || phase === 'done') &&
        (openSection === 'qr' ||
          openSection === 'my-coupons' ||
          openSection === 'notices' ||
          openSection === 'catalog') && (
        <section style={{ marginTop: 28 }}>
          {openSection === 'qr' && event.admissionQrEnabled && (
            <div ref={openContentRef} style={{ scrollMarginTop: 12 }}>
              {sectionCloseRow}
            <div style={{ ...cardStyle, padding: 14, marginTop: 12, marginBottom: 22 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24">
                  <path
                    d="M4 4h5v5H4zM15 4h5v5h-5zM4 15h5v5H4zM15 15h2v2h-2zM20 15h-1v1h1zM18 18h2v2h-2zM15 18h1v2h-3v-2h2z"
                    fill={VIOLET}
                  />
                  <path d="M6.5 6.5h1v1h-1zM17.5 6.5h1v1h-1zM6.5 17.5h1v1h-1z" fill={VIOLET} />
                </svg>
                <span style={{ fontWeight: 800, fontSize: 15.5, flex: 1 }}>
                  {uiText(locale, 'admissionQrTitle')}
                </span>
                <span
                  style={{
                    backgroundColor: admissionQr?.stored ? VIOLET : '#e5e7eb',
                    color: admissionQr?.stored ? '#ffffff' : '#4b5563',
                    borderRadius: 999,
                    padding: '3px 11px',
                    fontSize: 12,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {admissionQr?.stored
                    ? uiText(locale, 'admissionQrStored')
                    : uiText(locale, 'admissionQrNotStored')}
                </span>
                {!admissionQr?.stored && !qrEditing && (
                  <button
                    onClick={() => {
                      setQrFeedback(null);
                      setQrEditing(true);
                    }}
                    style={{
                      padding: '8px 14px',
                      fontWeight: 700,
                      fontSize: 13.5,
                      backgroundColor: VIOLET,
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: 10,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {uiText(locale, 'admissionQrRegisterButton')}
                  </button>
                )}
                {admissionQr?.stored && !qrEditing && (
                  <button
                    onClick={() => setQrExpanded((v) => !v)}
                    aria-expanded={qrExpanded}
                    style={{
                      padding: '8px 14px',
                      fontWeight: 700,
                      fontSize: 13.5,
                      backgroundColor: VIOLET,
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: 10,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {qrExpanded
                      ? uiText(locale, 'admissionQrHideButton')
                      : uiText(locale, 'admissionQrShowButton')}
                  </button>
                )}
              </div>

              {admissionQr?.stored && qrExpanded && !qrEditing && (
                <>
                  <div
                    style={{
                      marginTop: 14,
                      backgroundColor: '#ffffff',
                      border: '1px solid #e2e8f0',
                      borderRadius: 14,
                      padding: 14,
                      display: 'flex',
                      justifyContent: 'center',
                    }}
                  >
                    <QRCodeSVG value={admissionQr.content ?? ''} size={208} />
                  </div>
                  <p
                    style={{
                      fontSize: 14.5,
                      fontWeight: 800,
                      color: VIOLET,
                      textAlign: 'center',
                      margin: '12px 0 0',
                    }}
                  >
                    {uiText(locale, 'admissionQrShowNote')}
                  </p>
                  <p
                    style={{
                      fontSize: 12,
                      color: '#64748b',
                      textAlign: 'center',
                      margin: '6px 0 0',
                      wordBreak: 'break-all',
                    }}
                  >
                    {admissionQr.content}
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                    <button
                      onClick={() => {
                        setQrFeedback(null);
                        setQrEditing(true);
                      }}
                      disabled={qrBusy}
                      style={{
                        flex: 1,
                        padding: '10px 12px',
                        fontWeight: 700,
                        fontSize: 13.5,
                        backgroundColor: '#ffffff',
                        color: VIOLET,
                        border: `1px solid ${VIOLET}`,
                        borderRadius: 10,
                        cursor: 'pointer',
                      }}
                    >
                      {uiText(locale, 'admissionQrRescanButton')}
                    </button>
                    <button
                      onClick={() => void handleDeleteAdmissionQr()}
                      disabled={qrBusy}
                      style={{
                        padding: '10px 16px',
                        fontWeight: 700,
                        fontSize: 13.5,
                        backgroundColor: '#ffffff',
                        color: '#b91c1c',
                        border: '1px solid #fecaca',
                        borderRadius: 10,
                        cursor: 'pointer',
                      }}
                    >
                      {uiText(locale, 'admissionQrDeleteButton')}
                    </button>
                  </div>
                </>
              )}

              {qrEditing && (
                <>
                  <p style={{ fontSize: 13, color: '#475569', margin: '10px 0 0' }}>
                    {uiText(locale, 'admissionQrIntro')}
                  </p>
                  {!qrScanning && (
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'relative',
                        marginTop: 12,
                        height: 180,
                        borderRadius: 14,
                        backgroundColor: '#101828',
                        backgroundImage:
                          'linear-gradient(rgba(255,255,255,0.055) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.055) 1px, transparent 1px)',
                        backgroundSize: '26px 26px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: 84,
                          height: 84,
                          border: '2px dashed rgba(255, 255, 255, 0.5)',
                          borderRadius: 10,
                        }}
                      />
                      <p
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          bottom: 10,
                          fontSize: 12,
                          color: 'rgba(255, 255, 255, 0.8)',
                          textAlign: 'center',
                          margin: 0,
                          padding: '0 16px',
                        }}
                      >
                        {uiText(locale, 'admissionQrScanHint')}
                      </p>
                    </div>
                  )}
                  <div
                    id="admission-qr-reader"
                    style={{
                      width: '100%',
                      marginTop: qrScanning ? 12 : 0,
                      borderRadius: 12,
                      overflow: 'hidden',
                    }}
                  />
                  {!qrScanning ? (
                    <button
                      onClick={() => void startQrCamera()}
                      disabled={qrBusy}
                      style={{ ...buttonStyle, marginTop: 12, opacity: qrBusy ? 0.6 : 1 }}
                    >
                      {uiText(locale, 'admissionQrCameraStart')}
                    </button>
                  ) : (
                    <button
                      onClick={() => void stopQrCamera()}
                      style={{
                        ...buttonStyle,
                        marginTop: 12,
                        backgroundColor: '#ffffff',
                        color: VIOLET,
                        border: `1px solid ${VIOLET}`,
                      }}
                    >
                      {uiText(locale, 'admissionQrCameraStop')}
                    </button>
                  )}
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginTop: 16 }}>
                    {uiText(locale, 'admissionQrManualLabel')}
                    <input
                      style={inputStyle}
                      type="text"
                      value={qrManual}
                      onChange={(e) => setQrManual(e.target.value)}
                      placeholder={uiText(locale, 'admissionQrManualPlaceholder')}
                    />
                  </label>
                  <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
                    <button
                      onClick={() => void saveAdmissionQrContent(qrManual)}
                      disabled={qrBusy || !qrManual.trim()}
                      style={{
                        flex: 1,
                        padding: '11px 12px',
                        fontWeight: 700,
                        fontSize: 14,
                        backgroundColor: VIOLET,
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: 10,
                        cursor: 'pointer',
                        opacity: qrBusy || !qrManual.trim() ? 0.6 : 1,
                      }}
                    >
                      {uiText(locale, 'admissionQrSaveButton')}
                    </button>
                    <button
                      onClick={() => {
                        void stopQrCamera();
                        setQrEditing(false);
                        setQrManual('');
                        setQrFeedback(null);
                      }}
                      style={{
                        padding: '11px 14px',
                        fontWeight: 700,
                        fontSize: 14,
                        background: 'none',
                        color: '#475569',
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      {uiText(locale, 'admissionQrCancelButton')}
                    </button>
                  </div>
                </>
              )}

              {qrFeedback && (
                <p
                  role="status"
                  style={
                    qrFeedback.error
                      ? feedbackStyle
                      : {
                          marginTop: 12,
                          fontSize: 14,
                          backgroundColor: '#eef7fb',
                          border: '1px solid #bfe3f5',
                          borderRadius: 10,
                          padding: '9px 12px',
                        }
                  }
                >
                  {qrFeedback.text}
                </p>
              )}
            </div>
            </div>
          )}

          {openSection === 'my-coupons' && myClaims.length > 0 && (
            <div ref={openContentRef} style={{ scrollMarginTop: 12 }}>
              {sectionCloseRow}
              <h2
                style={{
                  fontSize: 17,
                  fontWeight: 800,
                  margin: '12px 0 0',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24">
                  <rect x="4" y="3" width="16" height="18" rx="2.5" fill="none" stroke={VIOLET} strokeWidth="2" />
                  <path d="M8 8.5h8M8 12.5h8M8 16.5h5" stroke={VIOLET} strokeWidth="2" strokeLinecap="round" />
                </svg>
                <span style={{ flex: 1 }}>{uiText(locale, 'myCouponsTitle')}</span>
                <span style={{ fontSize: 13, color: '#64748b', fontWeight: 600 }}>
                  {uiText(locale, 'itemsCount', { count: String(myClaims.length) })}
                </span>
              </h2>
              {myClaims.map((claim) => {
                const catalogCoupon = couponById.get(claim.couponId);
                const detailParts = [
                  catalogCoupon?.description,
                  uiText(locale, 'validUntil', { date: endDateLabel }),
                ].filter((part): part is string => Boolean(part));
                return claim.status === 'redeemed' ? (
                  <article
                    key={claim.claimId}
                    style={{
                      backgroundColor: '#e9edf2',
                      borderRadius: 16,
                      padding: 16,
                      marginTop: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          backgroundColor: '#6b7280',
                          color: '#ffffff',
                          borderRadius: 6,
                          padding: '3px 10px',
                          fontWeight: 700,
                          fontSize: 12,
                        }}
                      >
                        {uiText(locale, 'usedStamp')}
                      </span>
                      <span style={{ fontSize: 13, color: '#6b7280' }}>
                        🏢 {claim.exhibitorName}
                      </span>
                    </div>
                    <div style={{ fontWeight: 800, fontSize: 16, color: '#4b5563', marginTop: 8 }}>
                      {claim.title}
                    </div>
                    <p style={{ fontSize: 13, margin: '6px 0 0', color: '#6b7280' }}>
                      {uiText(locale, 'redeemedNote')}
                    </p>
                  </article>
                ) : (
                  <article
                    key={claim.claimId}
                    style={{
                      background: CARD_GRADIENT,
                      border: '1px solid #bfe3f5',
                      borderRadius: 16,
                      padding: 16,
                      marginTop: 12,
                      boxShadow: '0 2px 8px rgba(14, 127, 196, 0.12)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          backgroundColor: CLAIM_BLUE,
                          color: '#ffffff',
                          borderRadius: 6,
                          padding: '3px 10px',
                          fontWeight: 700,
                          fontSize: 12,
                        }}
                      >
                        {uiText(locale, 'claimedBadge')}
                      </span>
                      <span style={{ fontSize: 13, color: '#475569' }}>
                        🏢 {claim.exhibitorName}
                      </span>
                    </div>
                    <div style={{ fontWeight: 800, fontSize: 17, marginTop: 8 }}>{claim.title}</div>
                    {detailParts.length > 0 && (
                      <p style={{ fontSize: 12.5, color: '#475569', margin: '4px 0 0' }}>
                        {detailParts.join(' / ')}
                      </p>
                    )}
                    {effectiveOpenClaimId === claim.claimId ? (
                      <>
                        <div
                          style={{
                            marginTop: 14,
                            backgroundColor: '#ffffff',
                            borderRadius: 14,
                            padding: 14,
                            display: 'flex',
                            justifyContent: 'center',
                          }}
                        >
                          <QRCodeSVG value={claim.claimId} size={176} />
                        </div>
                        <p
                          style={{
                            fontSize: 14.5,
                            fontWeight: 800,
                            color: VIOLET,
                            textAlign: 'center',
                            margin: '12px 0 0',
                          }}
                        >
                          {uiText(locale, 'showQrNote')}
                        </p>
                        {daysLeft >= 0 && (
                          <p
                            style={{
                              fontSize: 12.5,
                              color: '#475569',
                              textAlign: 'center',
                              margin: '4px 0 0',
                            }}
                          >
                            {uiText(locale, 'daysLeft', { days: String(daysLeft) })}
                          </p>
                        )}
                        <div style={{ textAlign: 'center' }}>
                          <button
                            onClick={() => setOpenClaimId(null)}
                            aria-expanded={true}
                            style={{
                              marginTop: 10,
                              padding: '6px 14px',
                              fontWeight: 700,
                              fontSize: 13,
                              background: 'none',
                              color: VIOLET,
                              border: 'none',
                              cursor: 'pointer',
                              textDecoration: 'underline',
                            }}
                          >
                            {uiText(locale, 'hideQr')}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        onClick={() => setOpenClaimId(claim.claimId)}
                        aria-expanded={false}
                        style={{
                          marginTop: 12,
                          padding: '10px 18px',
                          fontWeight: 700,
                          fontSize: 14,
                          backgroundColor: VIOLET,
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {uiText(locale, 'showQr')}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {openSection === 'notices' && notices.length > 0 && (
            <div ref={openContentRef} style={{ scrollMarginTop: 12 }}>
              {sectionCloseRow}
            <section style={{ marginTop: 12 }}>
              <h2
                style={{
                  fontSize: 17,
                  fontWeight: 800,
                  margin: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span aria-hidden="true">🔔</span>
                <span style={{ flex: 1 }}>{uiText(locale, 'noticesTitle')}</span>
                <span style={{ fontSize: 13, color: '#64748b', fontWeight: 600 }}>
                  {uiText(locale, 'itemsCount', { count: String(notices.length) })}
                </span>
              </h2>
              {notices.map((notice) => {
                const sentDate = notice.sentAt ? new Date(notice.sentAt) : null;
                const sentLabel =
                  sentDate && !Number.isNaN(sentDate.getTime())
                    ? sentDate.toLocaleString(locale, {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '';
                return (
                  <article
                    key={notice.id}
                    style={{ ...cardStyle, padding: 14, marginTop: 10 }}
                  >
                    <div style={{ fontWeight: 800, fontSize: 15.5 }}>{notice.title}</div>
                    {sentLabel && (
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                        {sentLabel}
                      </div>
                    )}
                    <p style={{ fontSize: 13.5, margin: '6px 0 0', whiteSpace: 'pre-wrap' }}>
                      {notice.body}
                    </p>
                    {notice.attachment?.type === 'image' && (
                      <a
                        href={notice.attachment.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ display: 'block', marginTop: 10 }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={notice.attachment.url}
                          alt={notice.title}
                          style={{
                            display: 'block',
                            width: '100%',
                            borderRadius: 12,
                            border: '1px solid #e2e8f0',
                          }}
                        />
                      </a>
                    )}
                    {notice.attachment?.type === 'pdf' && (
                      <a
                        href={notice.attachment.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          display: 'block',
                          marginTop: 10,
                          padding: '11px 12px',
                          borderRadius: 12,
                          border: '1px solid #bfe3f5',
                          backgroundColor: '#eef7fb',
                          fontWeight: 700,
                          fontSize: 14,
                          color: VIOLET,
                          textDecoration: 'none',
                        }}
                      >
                        📄 {uiText(locale, 'noticePdfLabel')}
                      </a>
                    )}
                  </article>
                );
              })}
            </section>
            </div>
          )}

          {openSection === 'catalog' && (
            <div ref={openContentRef} style={{ scrollMarginTop: 12 }}>
              {sectionCloseRow}
          <div style={{ position: 'relative', marginTop: 12 }}>
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: 14,
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: 15,
                color: '#64748b',
                pointerEvents: 'none',
              }}
            >
              🔍
            </span>
            <input
              style={{
                display: 'block',
                width: '100%',
                padding: '12px 14px 12px 40px',
                border: 'none',
                borderRadius: 999,
                fontSize: 15,
                backgroundColor: '#edf0f4',
                boxSizing: 'border-box',
                color: '#0f172a',
              }}
              type="search"
              value={couponQuery}
              onChange={(e) => setCouponQuery(e.target.value)}
              placeholder={uiText(locale, 'searchPlaceholder')}
              aria-label={uiText(locale, 'searchPlaceholder')}
            />
          </div>

          <h3
            style={{
              fontSize: 17,
              fontWeight: 800,
              marginTop: 22,
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
            }}
          >
            <span aria-hidden="true" style={{ color: VIOLET, fontSize: 15 }}>
              ▾
            </span>
            <span style={{ flex: 1 }}>{uiText(locale, 'catalogTitle')}</span>
            {coupons.length > 0 && (
              <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>
                {uiText(locale, 'catalogSummary', {
                  companies: String(totalCompanies),
                  count: String(coupons.length),
                })}
              </span>
            )}
          </h3>
          {couponMessage && (
            <p
              role="status"
              style={{
                marginTop: 10,
                fontSize: 14,
                backgroundColor: '#eef7fb',
                border: '1px solid #bfe3f5',
                borderRadius: 10,
                padding: '9px 12px',
              }}
            >
              {couponMessage}
            </p>
          )}
          {couponGroups.length === 0 && (
            <p style={{ fontSize: 13, color: '#64748b', marginTop: 12 }}>
              {uiText(locale, 'noCoupons')}
            </p>
          )}
          {couponGroups.map((group) => {
            const open = searching || openGroups.has(group.exhibitorName);
            return (
              <div key={group.exhibitorName} style={{ ...cardStyle, marginTop: 12, overflow: 'hidden' }}>
                <button
                  onClick={() => toggleGroup(group.exhibitorName)}
                  aria-expanded={open}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '15px 14px',
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                    boxSizing: 'border-box',
                  }}
                >
                  <span style={{ fontWeight: 800, fontSize: 16, flex: 1 }}>
                    {group.exhibitorName}
                  </span>
                  <span
                    style={{
                      backgroundColor: open ? VIOLET : '#e5e7eb',
                      color: open ? '#ffffff' : '#4b5563',
                      borderRadius: 999,
                      padding: '3px 11px',
                      fontSize: 12,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {uiText(locale, 'couponCount', { count: String(group.coupons.length) })}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{
                      color: open ? VIOLET : '#9ca3af',
                      fontWeight: 800,
                      fontSize: open ? 15 : 20,
                      lineHeight: 1,
                    }}
                  >
                    {open ? '▾' : '›'}
                  </span>
                </button>
                {open &&
                  (() => {
                    const shop = shops.find(
                      (s) => s.name === group.exhibitorName,
                    );
                    return shop ? (
                      <div style={{ padding: '0 14px 14px' }}>
                        <ShopLpPageView
                          shopName={shop.name}
                          imageUrl={shop.imageUrl}
                          lpPage={shop.lpPage}
                          locale={locale}
                        />
                      </div>
                    ) : null;
                  })()}
                {open &&
                  group.coupons.map((coupon) => {
                    const claim = myClaims.find((c) => c.couponId === coupon.id);
                    return (
                      <div
                        key={coupon.id}
                        style={{ padding: '13px 14px 15px', borderTop: '1px solid #f1f5f9' }}
                      >
                        {coupon.keywords[0] && (
                          <span
                            style={{
                              display: 'inline-block',
                              backgroundColor: VIOLET_BRIGHT,
                              color: '#ffffff',
                              borderRadius: 6,
                              padding: '3px 10px',
                              fontWeight: 700,
                              fontSize: 12,
                            }}
                          >
                            {coupon.keywords[0]}
                          </span>
                        )}
                        <div style={{ fontWeight: 800, fontSize: 16, marginTop: coupon.keywords[0] ? 7 : 0 }}>
                          {coupon.title}
                        </div>
                        {coupon.description && (
                          <p style={{ fontSize: 13, color: '#475569', marginTop: 4 }}>
                            {coupon.description}
                          </p>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                          <button
                            onClick={() => void handleClaim(coupon.id)}
                            disabled={busy || claim !== undefined}
                            style={{
                              padding: '10px 22px',
                              fontWeight: 700,
                              fontSize: 15,
                              borderRadius: 10,
                              border: 'none',
                              backgroundColor: claim ? '#e2e8f0' : CLAIM_BLUE,
                              color: claim ? '#64748b' : '#ffffff',
                              cursor: claim ? 'default' : 'pointer',
                            }}
                          >
                            {claim
                              ? claim.status === 'redeemed'
                                ? uiText(locale, 'redeemedButton')
                                : uiText(locale, 'claimedButton')
                              : uiText(locale, 'claimButton')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}
            </div>
          )}
        </section>
      )}

      {phase === 'register' && (
        <div
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 20,
          }}
        >
          <div style={{ maxWidth: 480, margin: '0 auto', padding: '0 16px 14px' }}>
            {message && (
              <p
                style={{
                  ...feedbackStyle,
                  marginTop: 0,
                  marginBottom: 10,
                  backgroundColor: '#ffffff',
                  border: '1px solid #fecaca',
                  borderRadius: 10,
                  padding: '9px 12px',
                }}
              >
                {message}
              </p>
            )}
            <div
              style={{
                background: HERO_GRADIENT,
                borderRadius: 18,
                padding: '14px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                boxShadow: '0 8px 22px rgba(14, 127, 196, 0.28)',
              }}
            >
              <div
                aria-hidden="true"
                style={{
                  width: 46,
                  height: 46,
                  borderRadius: '50%',
                  border: `2px solid ${VIOLET}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  backgroundColor: 'rgba(255, 255, 255, 0.55)',
                }}
              >
                <svg width="23" height="23" viewBox="0 0 24 24">
                  <path
                    d="M18 9.2a6 6 0 1 0-12 0c0 5.4-2.3 6.8-2.3 6.8h16.6S18 14.6 18 9.2Z"
                    fill={VIOLET}
                  />
                  <path d="M10.1 19.4a2 2 0 0 0 3.8 0" fill={VIOLET} />
                </svg>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ fontSize: 15.5, fontWeight: 800, color: INK, margin: 0 }}>
                  {uiText(locale, 'pushBannerTitle')}
                </p>
                <p style={{ fontSize: 12, color: '#4b4560', margin: '3px 0 0' }}>
                  {uiText(locale, 'pushBannerBody')}
                </p>
              </div>
              <button
                onClick={handleRegister}
                disabled={busy}
                style={{
                  padding: '12px 16px',
                  fontWeight: 800,
                  fontSize: 15,
                  backgroundColor: VIOLET,
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 12,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  opacity: busy ? 0.6 : 1,
                }}
              >
                {uiText(locale, 'pushBannerButton')}
              </button>
            </div>
          </div>
        </div>
      )}
      {phase === 'done' && event?.chatVisible && (
        <button
          type="button"
          onClick={() => setChatOpen(true)}
          aria-label={uiText(locale, 'chatTitle')}
          style={{
            position: 'fixed',
            right: 16,
            bottom: 88,
            zIndex: 40,
            width: 58,
            height: 58,
            borderRadius: '50%',
            border: 'none',
            backgroundColor: VIOLET,
            color: '#ffffff',
            fontSize: 24,
            cursor: 'pointer',
            boxShadow: '0 8px 22px rgba(14, 127, 196, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          💬
          {chatUnread > 0 && (
            <span
              style={{
                position: 'absolute',
                top: -4,
                right: -4,
                backgroundColor: '#dc2626',
                color: '#fff',
                fontSize: 12,
                fontWeight: 800,
                borderRadius: 999,
                padding: '2px 7px',
                boxShadow: '0 2px 6px rgba(220, 38, 38, 0.45)',
              }}
            >
              {chatUnread}
            </span>
          )}
        </button>
      )}
      {chatOpen && (
        <ChatOverlay
          locale={locale}
          url={`/e/${eventId}/chat`}
          onClose={() => {
            setChatOpen(false);
            void loadChatUnread();
          }}
        />
      )}
    </main>
  );
}
