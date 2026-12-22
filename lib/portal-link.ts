// lib/portal-link.ts
/**
 * 共通ポータル（Push-taro ポータル）への参加先登録クライアント（サーバー専用）。
 *
 * 本家（push-taro.com）の POST /api/portal/link へ、このアプリの参加先
 * （イベント）を登録・更新・削除する。本家側の契約は本家リポジトリの
 * lib/unified-portal.ts（parseLinkRequest）が正本:
 * - 認証はヘッダー x-portal-secret。本家側は製品ごとの環境変数
 *   PORTAL_LINK_SECRET_FES と照合する。こちらは環境変数
 *   PORTAL_LINK_SECRET に同じ値を持つ（Secret Manager で別途用意する）。
 * - 未設定の間は「まだ連携の準備ができていない」ものとして、
 *   すべての送信を静かにスキップする（呼び出し元の処理は止めない）。
 * - 送るのは本人キー（memberId）と参加先の表示情報・バッジ数だけ。
 *   電話番号などの個人情報は送らない。
 *
 * 呼び出しタイミング:
 * - 来場者登録の直後（lib/event-register.ts）: force で必ず送る。
 * - イベントトップを開いたとき（registration-status）: バッジ数が
 *   前回の控え（購読者レコードの portalBadgeSnapshot）と変わった
 *   ときだけ送り直す。
 * - イベント終了処理（lib/event-reset.ts の finalize）: 参加者ごとに
 *   remove を送り、共通ポータル側のタイルも消す。
 */
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { EVENT_SUBCOLLECTIONS, jstDateString, type EventConfig } from './event';
import { getEvent } from './event-store';
import { buildNotices, listCampaigns } from './event-push';
import { listClaimsByMember } from './event-coupon';
import { countUnreadNotices } from './portal';
import { resolveLocale } from './i18n';
import { eventVisitorUrl } from './app-origin';
import {
  UNIFIED_PORTAL_ORIGIN,
  UNIFIED_PORTAL_PRODUCT,
  parsePortalBadgeSnapshot,
  shouldSendPortalBadgeSync,
  type PortalBadgeCounts,
} from './portal-link-shared';

export const PORTAL_LINK_API_URL = `${UNIFIED_PORTAL_ORIGIN}/api/portal/link`;

/** 本家側の name 上限（DESTINATION_NAME_MAX_LENGTH）に合わせる。 */
const DESTINATION_NAME_MAX_LENGTH = 100;

const PORTAL_LINK_TIMEOUT_MS = 5_000;

/** 共有シークレット（未設定なら空文字）。呼び出しのたびに環境変数を読む。 */
export function portalLinkSecret(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.PORTAL_LINK_SECRET?.trim() ?? '';
}

/** 共通ポータル連携が有効か（シークレットが用意されているか）。 */
export function isUnifiedPortalLinkEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return portalLinkSecret(env).length > 0;
}

export interface PortalLinkDestinationInput {
  destinationId: string;
  name: string;
  iconUrl: string;
  themeColor: string | null;
  url: string;
  unreadCount: number;
  couponCount: number;
}

/** upsert のリクエストボディ（本家 parseLinkRequest の形・純粋関数）。 */
export function buildPortalUpsertBody(
  identityKey: string,
  destination: PortalLinkDestinationInput,
): Record<string, unknown> {
  return {
    action: 'upsert',
    product: UNIFIED_PORTAL_PRODUCT,
    identityKey,
    destination: {
      destinationId: destination.destinationId,
      name: destination.name.slice(0, DESTINATION_NAME_MAX_LENGTH),
      iconUrl: destination.iconUrl,
      themeColor: destination.themeColor,
      url: destination.url,
      unreadCount: destination.unreadCount,
      couponCount: destination.couponCount,
    },
  };
}

/** remove のリクエストボディ（本家 parseLinkRequest の形・純粋関数）。 */
export function buildPortalRemoveBody(
  identityKey: string,
  destinationId: string,
): Record<string, unknown> {
  return {
    action: 'remove',
    product: UNIFIED_PORTAL_PRODUCT,
    identityKey,
    destinationId,
  };
}

/**
 * 本家の登録 API へ POST する。成功（2xx かつ success:true）なら true。
 * シークレット未設定なら送信せず false。通信失敗・エラー応答でも
 * 例外にせず false を返す（呼び出し元の本処理を止めないため）。
 */
async function postPortalLink(body: Record<string, unknown>): Promise<boolean> {
  const secret = portalLinkSecret();
  if (!secret) return false;
  try {
    const res = await fetch(PORTAL_LINK_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-portal-secret': secret,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PORTAL_LINK_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn('[portal-link] 共通ポータルへの登録が失敗:', res.status);
      return false;
    }
    const data = (await res.json().catch(() => ({}))) as {
      success?: unknown;
    };
    if (data.success !== true) {
      console.warn('[portal-link] 共通ポータルへの登録が失敗: success でない応答');
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの登録をスキップ:', error);
    return false;
  }
}

/** 参加先タイルを登録・更新する（バッジ数もここで同期される）。 */
export async function upsertUnifiedPortalTile(
  identityKey: string,
  destination: PortalLinkDestinationInput,
): Promise<boolean> {
  return postPortalLink(buildPortalUpsertBody(identityKey, destination));
}

/** 参加先タイルを消す（イベント終了時）。 */
export async function removeUnifiedPortalTile(
  identityKey: string,
  destinationId: string,
): Promise<boolean> {
  return postPortalLink(buildPortalRemoveBody(identityKey, destinationId));
}

const REMOVE_CONCURRENCY = 10;

/**
 * 複数人分のタイル削除をまとめて送る（終了処理のチャンク削除から呼ぶ）。
 * 未設定なら何もしない。個別の失敗は握りつぶす（削除自体は進める）。
 */
export async function removeUnifiedPortalTiles(
  identityKeys: readonly string[],
  destinationId: string,
): Promise<void> {
  if (!isUnifiedPortalLinkEnabled()) return;
  for (let i = 0; i < identityKeys.length; i += REMOVE_CONCURRENCY) {
    const chunk = identityKeys.slice(i, i + REMOVE_CONCURRENCY);
    await Promise.all(
      chunk.map((key) => removeUnifiedPortalTile(key, destinationId)),
    );
  }
}

/**
 * 本人のバッジ数を数える。アプリ内ポータル（app/api/portal/home）と
 * 同じ数え方: 未読＝最終確認より後のお知らせ、クーポン＝取得済み件数。
 */
export async function computeMemberBadgeCounts(
  event: EventConfig,
  memberId: string,
  subscriber: Record<string, unknown>,
): Promise<PortalBadgeCounts> {
  const locale = resolveLocale(subscriber.lang, event.defaultLocale);
  const storedChannels = subscriber.channels;
  const channels = Array.isArray(storedChannels)
    ? storedChannels.filter((id): id is string => typeof id === 'string')
    : [];
  const campaigns = await listCampaigns(event.id);
  const notices = buildNotices(
    campaigns,
    locale,
    event.defaultLocale,
    undefined,
    channels,
  );
  const lastSeenAt =
    typeof subscriber.lastNoticeSeenAt === 'string'
      ? subscriber.lastNoticeSeenAt
      : null;
  const unreadCount = countUnreadNotices(notices, lastSeenAt);
  const claims = await listClaimsByMember(event.id, memberId);
  const couponCount = claims.filter((c) => c.status === 'claimed').length;
  return { unreadCount, couponCount, iconUrl: event.appIconUrl ?? '' };
}

/**
 * 共通ポータルのタイル（バッジ数）を現在の状態に合わせる。
 * 購読者レコードの portalBadgeSnapshot と現在の数を比べ、変わって
 * おらず今日すでに送れている場合は送らない（数が同じでも日が
 * 変われば送り直す）。送信できたら控えを更新する。
 * 未設定・未登録・イベント無しなら何もしない。
 */
export async function syncUnifiedPortalTile(
  eventId: string,
  memberId: string,
  options: { force?: boolean } = {},
): Promise<void> {
  if (!isUnifiedPortalLinkEnabled()) return;
  const event = await getEvent(eventId);
  if (!event) return;
  const subscriberRef = db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const subscriberSnap = await subscriberRef.get();
  if (!subscriberSnap.exists) return;
  const subscriber = subscriberSnap.data() ?? {};
  const counts = await computeMemberBadgeCounts(event, memberId, subscriber);
  const snapshot = parsePortalBadgeSnapshot(subscriber.portalBadgeSnapshot);
  const todayJst = jstDateString(new Date());
  if (
    !shouldSendPortalBadgeSync(snapshot, counts, options.force ?? false, todayJst)
  ) {
    return;
  }
  const sent = await upsertUnifiedPortalTile(memberId, {
    destinationId: eventId,
    name: event.name,
    // タイルのアイコンは主催者が設定したアプリ用アイコン（来場者
    // ページのホーム画面アイコンと同じ画像）。未設定なら空で、
    // ポータル側は文字タイルになる。
    iconUrl: event.appIconUrl ?? '',
    themeColor: null,
    url: eventVisitorUrl(eventId),
    unreadCount: counts.unreadCount,
    couponCount: counts.couponCount,
  });
  if (sent) {
    await subscriberRef.set(
      {
        portalBadgeSnapshot: {
          ...counts,
          iconUrl: event.appIconUrl ?? '',
          syncedDate: todayJst,
        },
        portalBadgeSyncedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
  }
}
