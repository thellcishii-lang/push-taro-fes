// lib/portal-link-shared.ts
/**
 * 共通ポータル（Push-taro ポータル）連携の共有定義（純粋関数のみ・
 * サーバー／クライアント共用）。
 *
 * 本家（push-taro.com）側の基盤は lib/unified-portal.ts（本家リポジトリ）。
 * 契約の要点:
 * - 製品 ID は 'fes'（本家 PORTAL_PRODUCTS の1つ）。
 * - 本人キー（identityKey）はこのアプリの memberId そのもの
 *   （端末 uid の SHA-256 ハッシュ＝16進64文字。本家の
 *   IDENTITY_KEY_PATTERN /^[A-Za-z0-9_.:-]{1,256}$/ に合致する）。
 * - 連携ボタンは GET /api/portal/session?link_product=fes&link_key=<memberId>
 *   へ向ける（本家が共通会員 Cookie を発行し /portal へ戻す）。
 *
 * サーバー側の送信処理は lib/portal-link.ts に置く。ここには
 * Firebase や秘密情報に触れるものを置かない。
 */

/** 共通ポータルの公開 origin */
export const UNIFIED_PORTAL_ORIGIN = 'https://push-taro.com';

/** 本家の製品一覧（PORTAL_PRODUCTS）における FES の製品 ID */
export const UNIFIED_PORTAL_PRODUCT = 'fes';

/** 共通ポータルの画面そのもの（マイポータルに戻る導線の飛び先） */
export const PORTAL_HOME_URL = 'https://push-taro.com/portal';

/** 共通ポータルのセッション発行 URL（連携ボタンの行き先）を組み立てる。 */
export function buildUnifiedPortalSessionUrl(
  memberId: string,
  options?: { addedDestinationId?: string },
): string {
  const params = new URLSearchParams({
    link_product: UNIFIED_PORTAL_PRODUCT,
    link_key: memberId,
  });
  // 1タップ追加の遷移では、追加した参加先（イベントID）を渡す。
  // 本家は紐付け後にそのタイルが実際に会員へ入っていることを確認
  // してから、ポータル画面へ追加完了の確認表示を渡す（タイルが
  // 無ければ確認表示は出ない＝嘘の完了表示をしない）。
  if (options?.addedDestinationId) {
    params.set('added_destination', options.addedDestinationId);
  }
  return `${UNIFIED_PORTAL_ORIGIN}/api/portal/session?${params.toString()}`;
}

/**
 * ブラウザ側で端末 uid から memberId を導く。
 * サーバー側の lib/event-coupon.ts `memberIdForDevice` と同じ規則
 * （'device:' 接頭辞付き SHA-256 の16進表記）。規則を変えるときは
 * 両方を一緒に変えること。
 */
export async function memberIdForDeviceInBrowser(
  deviceUid: string,
): Promise<string> {
  const data = new TextEncoder().encode(`device:${deviceUid.trim()}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 共通ポータルのタイルに出るバッジ数（未読のお知らせ／使えるクーポン）。 */
export interface PortalBadgeCounts {
  unreadCount: number;
  couponCount: number;
  /** 前回送ったタイルアイコン URL。旧控えには無い */
  iconUrl?: string;
  /** 最後に送信できた日（JST の YYYY-MM-DD）。旧控えには無い */
  syncedDate?: string;
}

/**
 * 購読者レコードに保存した「前回同期したバッジ数」の控えを解釈する。
 * 形が崩れていたら null（＝控え無しとして再送する）。
 */
export function parsePortalBadgeSnapshot(
  value: unknown,
): PortalBadgeCounts | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.unreadCount !== 'number' ||
    !Number.isFinite(v.unreadCount) ||
    typeof v.couponCount !== 'number' ||
    !Number.isFinite(v.couponCount)
  ) {
    return null;
  }
  return {
    unreadCount: v.unreadCount,
    couponCount: v.couponCount,
    ...(typeof v.iconUrl === 'string' ? { iconUrl: v.iconUrl } : {}),
    ...(typeof v.syncedDate === 'string' ? { syncedDate: v.syncedDate } : {}),
  };
}

/**
 * 共通ポータルへバッジ数を送り直す必要があるか（純粋関数）。
 * - force のときは常に対象（登録直後など）。
 * - 控えが無い（未同期）なら対象。
 * - 控えと現在の数が一致すれば送らない（イベントトップを開くたびの
 *   通信を、数が変わったときだけにするため）。
 * - ただし数が同じでも、前回送信日が今日（JST）でなければ送り直す。
 *   ポータル側で会員の付け替え等が起きてタイルが移っていない場合でも、
 *   翌日には本人の画面を開いた時点でタイルが戻るようにするため。
 */
export function shouldSendPortalBadgeSync(
  snapshot: PortalBadgeCounts | null,
  counts: PortalBadgeCounts,
  force: boolean = false,
  todayJst?: string,
): boolean {
  if (force) return true;
  if (!snapshot) return true;
  if (
    snapshot.unreadCount !== counts.unreadCount ||
    snapshot.couponCount !== counts.couponCount
  ) {
    return true;
  }
  // アイコンが変わったら件数が同じでも送り直す（旧控えは未設定扱い）
  if (counts.iconUrl !== undefined && (snapshot.iconUrl ?? '') !== counts.iconUrl) {
    return true;
  }
  if (todayJst && snapshot.syncedDate !== todayJst) return true;
  return false;
}

/**
 * この参加先（イベント）がマイポータルへ追加済みか（純粋関数）。
 *
 * 正はサーバー側の購読者レコード:
 * - portalAddedAt … 本人が「マイポータルに追加」を押してタイル送信が
 *   成功した時刻（ISO 文字列）
 * - portalBadgeSnapshot … タイル送信の控え。明示追加の形になる前に
 *   自動同期で既にタイルが入っている人は、控えがあれば追加済みとして
 *   扱う（既存の人のタイルを取り上げない）
 * どちらも無ければ未追加。端末側の保存（localStorage 等）では判定しない。
 * 日次リセットで購読者レコードごと消えた場合は未追加に戻る。
 */
export function isParticipationAddedToPortal(
  subscriber: {
    portalAddedAt?: unknown;
    portalBadgeSnapshot?: unknown;
  } | null | undefined,
): boolean {
  if (!subscriber) return false;
  if (
    typeof subscriber.portalAddedAt === 'string' &&
    subscriber.portalAddedAt.trim()
  ) {
    return true;
  }
  return parsePortalBadgeSnapshot(subscriber.portalBadgeSnapshot) !== null;
}
