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
 * - 参加先の追加は本人の1タップ（addParticipationToPortal）が起点。
 *   未追加の人は自動同期せず、追加済みの人だけバッジ同期を続ける。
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
  isParticipationAddedToPortal,
  parsePortalBadgeSnapshot,
  shouldSendPortalBadgeSync,
  type PortalBadgeCounts,
} from './portal-link-shared';

export { isParticipationAddedToPortal } from './portal-link-shared';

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
 * ポータル統合コード発行のリクエストボディ（純粋関数）。
 * 主案内の逆向き（2026-12-22）: このアプリ側でコードを発行し、
 * 残したいポータル（ホーム画面のマイポータル）の設定画面に
 * 貼ってもらう。貼った側の会員が残り、本人の会員が吸収される
 * （本家 lib/portal-merge-code.ts）。
 * 本人キーが未連携なら本家は会員を作らず code: 'not_linked' で弾く。
 */
export function buildMergeCodeIssueLinkBody(
  identityKey: string,
): Record<string, unknown> {
  return {
    action: 'merge-code-issue',
    product: UNIFIED_PORTAL_PRODUCT,
    identityKey,
  };
}

/**
 * ポータル統合コード入力のリクエストボディ（純粋関数）。
 * 従来の向き（予備）: 残したいポータルで発行したコードをこの
 * アプリで入力し、本人の会員をそちらへ統合する
 * （本家 lib/portal-merge-code.ts）。
 */
export function buildMergeCodeLinkBody(
  identityKey: string,
  code: string,
): Record<string, unknown> {
  return {
    action: 'merge-code',
    product: UNIFIED_PORTAL_PRODUCT,
    identityKey,
    code,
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

/**
 * 登録 API へ POST し、応答 JSON も返す（統合コード発行のように
 * 戻り値が要る場合用）。シークレット未設定・通信失敗では
 * { ok: false, status: 0, data: null }。例外は投げない。
 */
async function postPortalLinkJson(
  body: Record<string, unknown>,
): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}> {
  const secret = portalLinkSecret();
  if (!secret) return { ok: false, status: 0, data: null };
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
    const data = (await res.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    if (!res.ok) {
      console.warn('[portal-link] 共通ポータルへの登録が失敗:', res.status);
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの登録をスキップ:', error);
    return { ok: false, status: 0, data: null };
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

function subscriberRef(eventId: string, memberId: string) {
  return db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
}

/**
 * この参加先がマイポータルへ追加済みかをサーバーの控えで判定する。
 * 購読者レコードが無い（未登録・日次リセット済み）場合は
 * registered: false。画面の「マイポータルに追加／追加済み」表示の
 * 正はここ。
 */
export async function getPortalAddedState(
  eventId: string,
  memberId: string,
): Promise<{ registered: boolean; added: boolean }> {
  const snap = await subscriberRef(eventId, memberId).get();
  if (!snap.exists) return { registered: false, added: false };
  return {
    registered: true,
    added: isParticipationAddedToPortal(snap.data() ?? {}),
  };
}

export type PortalAddResult =
  | 'added'
  | 'already-added'
  | 'not-registered'
  | 'failed';

/**
 * 共通ポータルのタイル（バッジ数）を現在の状態に合わせる。
 *
 * 追加は本人の1タップ（「マイポータルに追加」）が起点:
 * - 未追加の人は、登録・画面を開くたびの自動同期ではタイルを送らない。
 *   explicitAdd（追加ボタンの明示操作）のときだけ送り、送信成功後に
 *   portalAddedAt を控える。
 * - 追加済みの人（portalAddedAt あり、または自動同期時代の控え
 *   portalBadgeSnapshot あり）は従来どおり自動でバッジ同期する。
 *   購読者レコードの portalBadgeSnapshot と現在の数を比べ、変わって
 *   おらず今日すでに送れている場合は送らない（数が同じでも日が
 *   変われば送り直す）。送信できたら控えを更新する。
 * 未設定・未登録・イベント無しなら何もしない。戻り値は送信したか。
 */
export async function syncUnifiedPortalTile(
  eventId: string,
  memberId: string,
  options: { force?: boolean; explicitAdd?: boolean } = {},
): Promise<boolean> {
  const result = await syncPortalTileInternal(eventId, memberId, options);
  return result.sent;
}

/**
 * 「マイポータルに追加」の明示操作。タイルを本家へ送り、成功したら
 * 追加済みの控え（portalAddedAt）を残す。既に追加済みでも送り直す
 * （タイルがポータル側で欠けていた場合の自己修復を兼ねる）。
 */
export async function addParticipationToPortal(
  eventId: string,
  memberId: string,
): Promise<PortalAddResult> {
  const result = await syncPortalTileInternal(eventId, memberId, {
    force: true,
    explicitAdd: true,
  });
  if (result.status === 'not-registered') return 'not-registered';
  if (!result.sent) return 'failed';
  return result.wasAdded ? 'already-added' : 'added';
}

export type PortalMergeCodeResult =
  | 'merged'
  | 'not-registered'
  | 'wrong-direction'
  | 'failed';

export type PortalMergeCodeIssueResult =
  | { status: 'issued'; code: string; expiresAt: string }
  | { status: 'not-registered' }
  | { status: 'not-linked' }
  | { status: 'failed' };

/**
 * ポータル統合コードをこのアプリ側で発行する（主案内の逆向き）。
 *
 * 起きる場面: ホーム画面のマイポータルと、このアプリの参加先が
 * 指す共通会員が分かれてしまった場合。ここで表示したコードを
 * ホーム画面のマイポータルの設定（「ポータルをまとめる」）に
 * 貼ってもらうと、貼った側＝ホーム画面のポータルの会員が残り、
 * 本人の会員（タイル・本人キーの索引）がそちらへ吸収される。
 * ホーム画面のアイコンがそのまま正しくなる。
 *
 * 本人キーが本家側で未連携なら not-linked（会員は作られない）。
 * 先に「マイポータルに追加」してもらう案内を出すこと。
 * 統合がポータル側で完了した後は、タイルも索引も残った側へ
 * 移っているため、このアプリ側の追加済み表示（portalAddedAt /
 * portalBadgeSnapshot の控え）はそのまま正しく、次回のタイル同期
 * （日次再送・バッジ変化時）は本人キーの索引経由で残った側へ
 * 送られる。控えが同日・同件数で再送を止めても、タイル自体は
 * 統合で移っているため欠けない。
 */
export async function issuePortalMergeCode(
  eventId: string,
  memberId: string,
): Promise<PortalMergeCodeIssueResult> {
  if (!isUnifiedPortalLinkEnabled()) return { status: 'failed' };
  const state = await getPortalAddedState(eventId, memberId);
  if (!state.registered) return { status: 'not-registered' };
  const res = await postPortalLinkJson(buildMergeCodeIssueLinkBody(memberId));
  if (!res.ok) {
    if (res.data?.code === 'not_linked') return { status: 'not-linked' };
    return { status: 'failed' };
  }
  const code = typeof res.data?.code === 'string' ? res.data.code : '';
  const expiresAt =
    typeof res.data?.expiresAt === 'string' ? res.data.expiresAt : '';
  if (!code) return { status: 'failed' };
  return { status: 'issued', code, expiresAt };
}

/**
 * ポータル統合コードを本家へ送り、本人の会員をコード発行側の
 * ポータルへ統合する。
 *
 * 従来の向き（予備）: 残したいポータルの設定画面で発行したコードを
 * ここで入力すると、タイル・通知・チャット集約の宛先がそちらへ寄る。
 * 主案内は逆向き（issuePortalMergeCode でここから発行し、
 * ホーム画面のポータルに貼る）。このアプリで発行したコードが
 * ここに入力された場合は本家が wrong_direction で弾くので、
 * その旨を返してポータル側への貼り直しを案内する（コードは
 * 使用済みにならない）。
 *
 * 統合後はタイルを明示追加として送り直す。統合でタイルが移っていても
 * 送り直しは上書きで無害で、未追加だった人のタイルも統合先へ入る
 * （「追加済み」の表示と、実際に開くポータルの中身を一致させる）。
 */
export async function redeemPortalMergeCode(
  eventId: string,
  memberId: string,
  code: string,
): Promise<PortalMergeCodeResult> {
  if (!isUnifiedPortalLinkEnabled()) return 'failed';
  const state = await getPortalAddedState(eventId, memberId);
  if (!state.registered) return 'not-registered';
  const res = await postPortalLinkJson(buildMergeCodeLinkBody(memberId, code));
  if (!res.ok) {
    return res.data?.code === 'wrong_direction' ? 'wrong-direction' : 'failed';
  }
  // 統合自体は完了している。タイル送り直しはベストエフォート
  // （失敗しても次回画面を開いたときの日次再送で戻る。ここで失敗と
  //   言うと、使用済みコードの再入力を促してしまう）。
  await syncPortalTileInternal(eventId, memberId, {
    force: true,
    explicitAdd: true,
  }).catch(() => null);
  return 'merged';
}

async function syncPortalTileInternal(
  eventId: string,
  memberId: string,
  options: { force?: boolean; explicitAdd?: boolean },
): Promise<{
  sent: boolean;
  wasAdded: boolean;
  status: 'sent' | 'unchanged' | 'not-registered' | 'failed';
}> {
  if (!isUnifiedPortalLinkEnabled()) {
    return { sent: false, wasAdded: false, status: 'failed' };
  }
  const event = await getEvent(eventId);
  if (!event) {
    return { sent: false, wasAdded: false, status: 'not-registered' };
  }
  const ref = subscriberRef(eventId, memberId);
  const subscriberSnap = await ref.get();
  if (!subscriberSnap.exists) {
    return { sent: false, wasAdded: false, status: 'not-registered' };
  }
  const subscriber = subscriberSnap.data() ?? {};
  const added = isParticipationAddedToPortal(subscriber);
  // 未追加の人は自動同期しない（追加は本人の1タップから）
  if (!added && !options.explicitAdd) {
    return { sent: false, wasAdded: false, status: 'unchanged' };
  }
  const counts = await computeMemberBadgeCounts(event, memberId, subscriber);
  const snapshot = parsePortalBadgeSnapshot(subscriber.portalBadgeSnapshot);
  const todayJst = jstDateString(new Date());
  if (
    !options.explicitAdd &&
    !shouldSendPortalBadgeSync(snapshot, counts, options.force ?? false, todayJst)
  ) {
    return { sent: false, wasAdded: added, status: 'unchanged' };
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
  if (!sent) {
    return { sent: false, wasAdded: added, status: 'failed' };
  }
  await ref.set(
    {
      portalBadgeSnapshot: {
        ...counts,
        iconUrl: event.appIconUrl ?? '',
        syncedDate: todayJst,
      },
      portalBadgeSyncedAt: FieldValue.serverTimestamp(),
      // 明示追加の控え。送信が成功したときだけ付ける
      // （付ける前に失敗したら「追加済み」と嘘をつかないため）。
      ...(options.explicitAdd && !added
        ? { portalAddedAt: new Date().toISOString() }
        : {}),
    },
    { merge: true },
  );
  return { sent: true, wasAdded: added, status: 'sent' };
}
