// lib/event-coupon.ts
// Push-taro FES のクーポン基盤（events/{eventId} 配下）。
//
// - exhibitors/{exhibitorId}: 出店者（会社）。ログインはイベント専用の
//   アクセスコード方式（lib/exhibitor-access.ts）。ドキュメントにメール
//   アドレスとコードのハッシュ（accessCode フィールド）を持ち、Firebase
//   Auth のアカウントは作らない（Auth は主催者だけ）。
// - coupons/{couponId}: クーポン。必ず所有する出店者（exhibitorId）を持ち、
//   検索・一覧用に出店者名とキーワードを保持する。イベント全体で最大100件。
// - claims/{memberId}_{couponId}: 来場者の取得記録（端末キー）。
// - redemptions/{claimId}: 消込記録。
//
// 消込の鉄則: 出店者は自社クーポンしか消込できない。この判定は画面ではなく
// サーバー側（evaluateRedemption / redeemClaim）で必ず行う。
// 主催者（イベント所有者）は管理画面側の消込として全クーポンを消込できる。
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { EVENT_SUBCOLLECTIONS, MAX_COUPONS_PER_EVENT } from './event';
import { getEvent } from './event-store';
import { normalizeLocale, parseLocalizedTexts, pickLocalizedText, resolveLocale, type Locale } from './i18n';
import { translateText } from './translate';
import { uiText } from './ui-text';
import {
  parseLpPage,
  parsePageStyle,
  type ExhibitorLpPage,
  type ExhibitorPageStyle,
} from './event-lp-page';

// exhibitors / coupons はリセット・終了削除の対象外（個人情報を含まない台帳）。
// 削除対象は EVENT_SUBCOLLECTIONS の4つ（subscribers/members/claims/redemptions）。
export const EVENT_EXHIBITORS_COLLECTION = 'exhibitors';
export const EVENT_COUPONS_COLLECTION = 'coupons';

export interface EventExhibitor {
  id: string;
  name: string;
  /** 消込ログイン用メールアドレス。旧ドキュメント（Auth 方式時代）は null */
  email: string | null;
  /** アクセスコード（画面表記「パスワード」）が発行済みかどうか。
   * ハッシュ自体は API に出さない。 */
  hasAccessCode: boolean;
  /** 表示言語（個人の選択）。未設定ならイベントのデフォルト言語 */
  lang: Locale;
  /**
   * 出店者課金オプションの未払い確定による掲載停止フラグ。
   * ドキュメントのトップレベル項目 `billingSuspended` で管理する。
   * 未設定（undefined）の旧ドキュメントは停止でない扱い。
   * FES には出店者課金が無いため通常は常に false で、チャットの
   * ルートが「停止中の店をチャットに出さない」判定にだけ読む。
   * 停止中でも出店者ログイン・取得済みクーポンの消込は止めない。
   */
  billingSuspended: boolean;
  /**
   * チャット用のひとこと（LINE のステータスメッセージ相当）。
   * トーク一覧でこの店の行に出す。出店者本人がチャット画面で書く。
   * 未設定（旧ドキュメント）は空文字。
   */
  chatComment: string;
  /**
   * チャットアイコン画像 URL。チャットでこの店の発言やトーク一覧の
   * 行に相手へ出す。未設定（旧ドキュメント）は null で、表示側は
   * 既定の絵文字（🏪）に倒す。
   */
  chatIconUrl: string | null;
  /**
   * 有料モード時のチャット有効化フラグ（chatActive）。出店者本人が
   * チャット画面で有効化する（支払いの記録は出店者課金の既存フロー）。
   */
  chatActive: boolean;
  /**
   * 店舗ページの主写真 URL（https）。LP風ページのヒーローに出す。
   * 未設定（旧ドキュメント）は null。主写真は LP公開の必須ゲートには
   * 含めない（lib/event-lp-page.ts）。
   */
  imageUrl: string | null;
  /**
   * LP風ページのスロット（lib/event-lp-page.ts）。未設定は null で、
   * その場合は従来表示（移行不要）。
   */
  lpPage: ExhibitorLpPage | null;
  /** ページの表示方式。'lp' は LP風表示、'standard' は従来表示。 */
  pageStyle: ExhibitorPageStyle;
}

function mapExhibitor(
  id: string,
  data: Record<string, unknown>,
): EventExhibitor {
  return {
    id,
    name: String(data.name ?? ''),
    email:
      typeof data.email === 'string' && data.email ? data.email : null,
    hasAccessCode:
      typeof data.accessCode === 'string' && data.accessCode.length > 0,
    lang: normalizeLocale(data.lang),
    billingSuspended: data.billingSuspended === true,
    chatComment:
      typeof data.chatComment === 'string'
        ? data.chatComment.trim().replace(/\s*\n\s*/g, ' ').slice(0, 60)
        : '',
    chatIconUrl:
      typeof data.chatIconUrl === 'string' &&
      data.chatIconUrl.startsWith('https://') &&
      data.chatIconUrl.length <= 2048
        ? data.chatIconUrl
        : null,
    chatActive: data.chatActive === true,
    imageUrl:
      typeof data.imageUrl === 'string' &&
      data.imageUrl.startsWith('https://') &&
      data.imageUrl.length <= 2048
        ? data.imageUrl
        : null,
    lpPage: parseLpPage(data.lpPage),
    pageStyle: parsePageStyle(data.pageStyle),
  };
}

export interface EventCoupon {
  id: string;
  exhibitorId: string;
  exhibitorName: string;
  title: string;
  description: string;
  /** タイトルの言語別マップ（作成時に自動翻訳） */
  titleI18n: Partial<Record<Locale, string>>;
  /** 説明文の言語別マップ（同上） */
  descriptionI18n: Partial<Record<Locale, string>>;
  keywords: string[];
  active: boolean;
}

export interface EventClaim {
  id: string;
  memberId: string;
  couponId: string;
  exhibitorId: string;
  status: 'claimed' | 'redeemed';
}

/**
 * 端末の識別子（匿名認証の uid）から memberId を導く。
 * uid そのものをドキュメントIDにせず、'device:' という接頭辞付きでハッシュ化する
 * （lib/event-register.ts の登録側と同一式にすること）。
 * FES は端末認証のみで、電話番号は一切集めない。
 */
export function memberIdForDevice(deviceUid: string): string {
  return createHash('sha256').update(`device:${deviceUid.trim()}`).digest('hex');
}

export function claimIdFor(memberId: string, couponId: string): string {
  return `${memberId}_${couponId}`;
}

/** クーポン検索（会社名・タイトル・説明・キーワードに部分一致、大文字小文字を無視）。 */
export function filterCoupons(coupons: EventCoupon[], query: string): EventCoupon[] {
  const q = query.trim().toLowerCase();
  if (!q) return coupons;
  return coupons.filter((coupon) => {
    const haystack = [
      coupon.title,
      coupon.description,
      coupon.exhibitorName,
      ...coupon.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export type RedemptionActor =
  | { type: 'organizer' }
  | { type: 'exhibitor'; exhibitorId: string };

export type RedemptionDecision =
  | { allowed: true }
  | { allowed: false; reason: 'not-owner' | 'already-redeemed' | 'coupon-inactive' };

/**
 * 消込可否の判定（純粋関数）。
 * - 出店者は自社クーポンのみ。主催者は全クーポン可。
 * - 消込済みの取得記録は二度消しできない。
 */
export function evaluateRedemption(
  actor: RedemptionActor,
  coupon: Pick<EventCoupon, 'exhibitorId' | 'active'>,
  claim: Pick<EventClaim, 'status'>,
): RedemptionDecision {
  if (actor.type === 'exhibitor' && actor.exhibitorId !== coupon.exhibitorId) {
    return { allowed: false, reason: 'not-owner' };
  }
  if (!coupon.active) return { allowed: false, reason: 'coupon-inactive' };
  if (claim.status === 'redeemed') return { allowed: false, reason: 'already-redeemed' };
  return { allowed: true };
}

function eventRef(eventId: string) {
  return db.collection('events').doc(eventId);
}

function exhibitorsRef(eventId: string) {
  return eventRef(eventId).collection(EVENT_EXHIBITORS_COLLECTION);
}

function couponsRef(eventId: string) {
  return eventRef(eventId).collection(EVENT_COUPONS_COLLECTION);
}

// ─── 出店者 ───

/**
 * 出店者のチャット用プロフィール（ひとこと・アイコン）を保存する。
 * 渡された項目だけを書き換える。検証は呼び出し側（API）で行う前提で、
 * ここでは保存形へ寄せるだけ（ひとことは改行除去＋上限、アイコンは
 * https のみ。それ以外は null）。
 */
export async function updateExhibitorChatProfile(
  eventId: string,
  exhibitorId: string,
  patch: { chatComment?: string; chatIconUrl?: string | null },
): Promise<void> {
  const update: Record<string, unknown> = {};
  if (patch.chatComment !== undefined) {
    update.chatComment = patch.chatComment
      .trim()
      .replace(/\s*\n\s*/g, ' ')
      .slice(0, 60);
  }
  if (patch.chatIconUrl !== undefined) {
    update.chatIconUrl =
      patch.chatIconUrl &&
      patch.chatIconUrl.startsWith('https://') &&
      patch.chatIconUrl.length <= 2048
        ? patch.chatIconUrl
        : null;
  }
  if (Object.keys(update).length === 0) return;
  await eventRef(eventId)
    .collection(EVENT_EXHIBITORS_COLLECTION)
    .doc(exhibitorId)
    .update(update);
}

/**
 * 出店者のLP風ページ（主写真・スロット・表示方式）を保存する。
 * 渡された項目だけを書き換える。検証（スロットの厳密検証と 'lp' 化の
 * 必須ゲート）は呼び出し側（API）が lib/event-lp-page.ts で行う前提で、
 * ここでは保存形へ寄せるだけ（画像は https のみ。それ以外は null）。
 */
export async function updateExhibitorLpPage(
  eventId: string,
  exhibitorId: string,
  patch: {
    imageUrl?: string | null;
    lpPage?: ExhibitorLpPage | null;
    pageStyle?: ExhibitorPageStyle;
  },
): Promise<void> {
  const update: Record<string, unknown> = {};
  if (patch.imageUrl !== undefined) {
    update.imageUrl =
      patch.imageUrl &&
      patch.imageUrl.startsWith('https://') &&
      patch.imageUrl.length <= 2048
        ? patch.imageUrl
        : null;
  }
  if (patch.lpPage !== undefined) {
    update.lpPage = patch.lpPage;
  }
  if (patch.pageStyle !== undefined) {
    update.pageStyle = patch.pageStyle;
  }
  if (Object.keys(update).length === 0) return;
  await eventRef(eventId)
    .collection(EVENT_EXHIBITORS_COLLECTION)
    .doc(exhibitorId)
    .update(update);
}

/** 出店者の表示言語（個人の選択）を保存する。 */
export async function updateExhibitorLanguage(
  eventId: string,
  exhibitorId: string,
  lang: Locale,
): Promise<void> {
  await eventRef(eventId)
    .collection(EVENT_EXHIBITORS_COLLECTION)
    .doc(exhibitorId)
    .update({ lang });
}


export async function createExhibitor(
  eventId: string,
  input: { name: string; email?: string | null; lang?: Locale },
): Promise<EventExhibitor> {
  const name = input.name.trim();
  if (!name) throw new Error('出店者名が必要です');
  const event = await getEvent(eventId);
  const ref = exhibitorsRef(eventId).doc();
  const email = input.email?.trim().toLowerCase() || null;
  const exhibitor: EventExhibitor = {
    id: ref.id,
    name,
    email,
    hasAccessCode: false,
    lang: resolveLocale(input.lang, event?.defaultLocale),
    billingSuspended: false,
    chatComment: '',
    chatIconUrl: null,
    chatActive: false,
    imageUrl: null,
    lpPage: null,
    pageStyle: 'standard',
  };
  // hasAccessCode はドキュメントの accessCode フィールドから導く表示用の値で、
  // 保存するのは実フィールド（email / lang）だけ。
  const { hasAccessCode: _displayOnly, ...stored } = exhibitor;
  await ref.set({ ...stored, createdAt: FieldValue.serverTimestamp() });
  return exhibitor;
}

export async function listExhibitors(eventId: string): Promise<EventExhibitor[]> {
  const snap = await exhibitorsRef(eventId).get();
  return snap.docs.map((doc) => mapExhibitor(doc.id, doc.data()));
}

export async function getExhibitor(
  eventId: string,
  exhibitorId: string,
): Promise<EventExhibitor | null> {
  const doc = await exhibitorsRef(eventId).doc(exhibitorId).get();
  if (!doc.exists) return null;
  return mapExhibitor(doc.id, doc.data()!);
}

// ─── クーポン ───

/** クーポン上限に達しているか（上限はイベント設定の契約枠）。 */
export function isCouponCapReached(couponCount: number, couponCap: number): boolean {
  return couponCount >= couponCap;
}

export async function createCoupon(
  eventId: string,
  input: {
    exhibitorId: string;
    title: string;
    description?: string;
    keywords?: string[];
  },
): Promise<EventCoupon> {
  const exhibitor = await getExhibitor(eventId, input.exhibitorId);
  if (!exhibitor) throw new Error('出店者が見つかりません');
  const title = input.title.trim();
  if (!title) throw new Error('クーポンのタイトルが必要です');

  const event = await getEvent(eventId);
  const couponCap = event?.couponCap ?? MAX_COUPONS_PER_EVENT;
  const countSnap = await couponsRef(eventId).count().get();
  if (isCouponCapReached(countSnap.data().count, couponCap)) {
    throw new Error(`クーポンはイベント全体で最大${couponCap}件までです`);
  }

  const ref = couponsRef(eventId).doc();
  const description = (input.description ?? '').trim();
  // 作成時に翻訳を揃える。失敗時は空マップで続行（原文表示にフォールバック）。
  const [titleI18n, descriptionI18n] = await Promise.all([
    translateText(title),
    translateText(description),
  ]);
  const coupon: EventCoupon = {
    id: ref.id,
    exhibitorId: exhibitor.id,
    exhibitorName: exhibitor.name,
    title,
    description,
    titleI18n,
    descriptionI18n,
    keywords: (input.keywords ?? []).map((k) => k.trim()).filter(Boolean),
    active: true,
  };
  await ref.set({ ...coupon, createdAt: FieldValue.serverTimestamp() });
  return coupon;
}

export async function listCoupons(eventId: string): Promise<EventCoupon[]> {
  const snap = await couponsRef(eventId).get();
  return snap.docs.map((doc) => {
    const data = doc.data();
    return {
      id: doc.id,
      exhibitorId: String(data.exhibitorId ?? ''),
      exhibitorName: String(data.exhibitorName ?? ''),
      title: String(data.title ?? ''),
      description: String(data.description ?? ''),
      titleI18n: parseLocalizedTexts(data.titleI18n),
      descriptionI18n: parseLocalizedTexts(data.descriptionI18n),
      keywords: Array.isArray(data.keywords) ? (data.keywords as string[]) : [],
      active: data.active !== false,
    };
  });
}

export async function getCoupon(
  eventId: string,
  couponId: string,
): Promise<EventCoupon | null> {
  const doc = await couponsRef(eventId).doc(couponId).get();
  if (!doc.exists) return null;
  const data = doc.data()!;
  return {
    id: doc.id,
    exhibitorId: String(data.exhibitorId ?? ''),
    exhibitorName: String(data.exhibitorName ?? ''),
    title: String(data.title ?? ''),
    description: String(data.description ?? ''),
    titleI18n: parseLocalizedTexts(data.titleI18n),
    descriptionI18n: parseLocalizedTexts(data.descriptionI18n),
    keywords: Array.isArray(data.keywords) ? (data.keywords as string[]) : [],
    active: data.active !== false,
  };
}

// ─── 取得 ───

export type ClaimResult =
  | { ok: true; claimId: string; alreadyClaimed: boolean }
  | { ok: false; status: number; error: string };

export async function claimCoupon(
  eventId: string,
  couponId: string,
  memberId: string,
): Promise<ClaimResult> {
  const event = await getEvent(eventId);
  if (!event) return { ok: false, status: 404, error: 'イベントが見つかりません' };

  const memberRef = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.members)
    .doc(memberId);
  const memberSnap = await memberRef.get();
  if (!memberSnap.exists) {
    return { ok: false, status: 403, error: '先にイベントへ登録してください' };
  }

  const coupon = await getCoupon(eventId, couponId);
  if (!coupon || !coupon.active) {
    return { ok: false, status: 404, error: 'クーポンが見つかりません' };
  }

  const claimId = claimIdFor(memberId, couponId);
  const claimRef = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.claims)
    .doc(claimId);
  const claimSnap = await claimRef.get();
  if (claimSnap.exists) {
    // 取得済みは冪等に成功として返す（再取得で二重に持たせない）
    return { ok: true, claimId, alreadyClaimed: true };
  }

  await claimRef.set({
    memberId,
    couponId,
    exhibitorId: coupon.exhibitorId,
    status: 'claimed',
    claimedAt: FieldValue.serverTimestamp(),
  });
  return { ok: true, claimId, alreadyClaimed: false };
}

export interface MemberClaimView {
  claimId: string;
  couponId: string;
  title: string;
  exhibitorName: string;
  status: 'claimed' | 'redeemed';
}

/** 来場者本人の取得済みクーポン一覧（クーポン情報を付けて返す）。
 * locale があればタイトルをその言語で返す（作成時の自動翻訳を使用）。 */
export async function listClaimsByMember(
  eventId: string,
  memberId: string,
  locale?: Locale,
): Promise<MemberClaimView[]> {
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.claims)
    .where('memberId', '==', memberId)
    .get();
  const event = locale ? await getEvent(eventId) : null;
  const views: MemberClaimView[] = [];
  for (const doc of snap.docs) {
    const data = doc.data();
    const coupon = await getCoupon(eventId, String(data.couponId ?? ''));
    views.push({
      claimId: doc.id,
      couponId: String(data.couponId ?? ''),
      title: coupon
        ? (locale
            ? pickLocalizedText(coupon.titleI18n, locale, event?.defaultLocale)
            : '') || coupon.title
        : locale
          ? uiText(locale, 'deletedCoupon')
          : '（削除されたクーポン）',
      exhibitorName: coupon?.exhibitorName ?? '',
      status: data.status === 'redeemed' ? 'redeemed' : 'claimed',
    });
  }
  return views;
}

// ─── 件数集計 ───

export interface CouponClaimCounts {
  claimedCount: number;
  redeemedCount: number;
}

/** 取得記録をクーポンごとに集計する純粋関数。
 * claimedCount は取得総数、redeemedCount はそのうち消込済みの数。 */
export function tallyClaimsByCoupon(
  claims: Array<Pick<EventClaim, 'couponId' | 'status'>>,
): Map<string, CouponClaimCounts> {
  const tally = new Map<string, CouponClaimCounts>();
  for (const claim of claims) {
    const counts = tally.get(claim.couponId) ?? { claimedCount: 0, redeemedCount: 0 };
    counts.claimedCount += 1;
    if (claim.status === 'redeemed') counts.redeemedCount += 1;
    tally.set(claim.couponId, counts);
  }
  return tally;
}

/** 1出店者分の取得・消込件数をクーポンごとに返す（出店者画面の件数表示用）。
 * claims ドキュメントは exhibitorId を保持するので、その出店者の分だけを
 * 1クエリで読み、他社の記録には触れない。 */
/**
 * クーポンの内容変更（タイトル・説明・キーワード・公開状態）。
 * 公開状態（active）は主催者の担当で、指定した場合だけ変える
 * （出店者の自分専用キー経路は active を渡さないため従来どおり
 * 変わらない。AI編集 E5 で主催者側の切り替えを開く）。
 * 変更した項目の翻訳は作り直す
 * （翻訳に失敗したら空マップで原文表示にフォールバック）。
 * 対象が無ければ null。
 */
export async function updateCoupon(
  eventId: string,
  couponId: string,
  input: {
    title?: string;
    description?: string;
    keywords?: string[];
    active?: boolean;
  },
): Promise<EventCoupon | null> {
  const ref = couponsRef(eventId).doc(couponId);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const update: Record<string, unknown> = {};
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) throw new Error('クーポンのタイトルが必要です');
    update.title = title;
    update.titleI18n = await translateText(title);
  }
  if (input.description !== undefined) {
    const description = input.description.trim();
    update.description = description;
    update.descriptionI18n = await translateText(description);
  }
  if (input.keywords !== undefined) {
    update.keywords = input.keywords.map((k) => k.trim()).filter(Boolean);
  }
  if (input.active !== undefined) {
    update.active = input.active;
  }
  if (Object.keys(update).length > 0) {
    await ref.update(update);
  }
  return getCoupon(eventId, couponId);
}

/** クーポン削除の可否判定（純粋関数）。取得記録が残るものは履歴保護で残す。 */
export function evaluateCouponDeletion(counts: {
  claimedCount: number;
  redeemedCount: number;
}): { deletable: true } | { deletable: false } {
  return counts.claimedCount > 0 ? { deletable: false } : { deletable: true };
}

/** 1クーポン分の取得・消込件数（削除判定用）。 */
export async function countClaimsForCoupon(
  eventId: string,
  couponId: string,
): Promise<{ claimedCount: number; redeemedCount: number }> {
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.claims)
    .where('couponId', '==', couponId)
    .get();
  let redeemedCount = 0;
  for (const doc of snap.docs) {
    if (doc.data().status === 'redeemed') redeemedCount += 1;
  }
  return { claimedCount: snap.size, redeemedCount };
}

export type DeleteCouponResult =
  | { ok: true; coupon: EventCoupon }
  | { ok: false; reason: 'not-found' }
  | {
      ok: false;
      reason: 'has-claims';
      coupon: EventCoupon;
      claimedCount: number;
      redeemedCount: number;
    };

/**
 * クーポンを削除する。来場者の取得記録が残っているクーポンは
 * 履歴保護のため削除できない（表示を止める場合は主催者が
 * 非公開化する）。
 */
export async function deleteCoupon(
  eventId: string,
  couponId: string,
): Promise<DeleteCouponResult> {
  const coupon = await getCoupon(eventId, couponId);
  if (!coupon) return { ok: false, reason: 'not-found' };
  const counts = await countClaimsForCoupon(eventId, couponId);
  if (!evaluateCouponDeletion(counts).deletable) {
    return { ok: false, reason: 'has-claims', coupon, ...counts };
  }
  await couponsRef(eventId).doc(couponId).delete();
  return { ok: true, coupon };
}

// ─── 取得 ───


export async function countClaimsByExhibitor(
  eventId: string,
  exhibitorId: string,
): Promise<Map<string, CouponClaimCounts>> {
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.claims)
    .where('exhibitorId', '==', exhibitorId)
    .get();
  return tallyClaimsByCoupon(
    snap.docs.map((doc) => {
      const data = doc.data();
      return {
        couponId: String(data.couponId ?? ''),
        status: (data.status === 'redeemed' ? 'redeemed' : 'claimed') as EventClaim['status'],
      };
    }),
  );
}

// ─── 消込 ───

export type RedeemResult =
  | { ok: true; claimId: string }
  | { ok: false; status: number; error: string };

type RedemptionRejection = 'not-owner' | 'already-redeemed' | 'coupon-inactive';

const REDEMPTION_ERRORS: Record<
  RedemptionRejection,
  { status: number; error: string }
> = {
  'not-owner': { status: 403, error: '他社のクーポンは消込できません' },
  'already-redeemed': { status: 409, error: 'このクーポンは消込済みです' },
  'coupon-inactive': { status: 409, error: 'このクーポンは現在無効です' },
};

export async function redeemClaim(
  eventId: string,
  claimId: string,
  actor: RedemptionActor,
): Promise<RedeemResult> {
  const claimRef = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.claims)
    .doc(claimId);
  const redemptionRef = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.redemptions)
    .doc(claimId);

  return db.runTransaction(async (tx) => {
    const claimSnap = await tx.get(claimRef);
    if (!claimSnap.exists) {
      return { ok: false, status: 404, error: '取得記録が見つかりません' } as RedeemResult;
    }
    const claimData = claimSnap.data()!;
    const claim: EventClaim = {
      id: claimSnap.id,
      memberId: String(claimData.memberId ?? ''),
      couponId: String(claimData.couponId ?? ''),
      exhibitorId: String(claimData.exhibitorId ?? ''),
      status: claimData.status === 'redeemed' ? 'redeemed' : 'claimed',
    };

    const coupon = await getCoupon(eventId, claim.couponId);
    if (!coupon) {
      return { ok: false, status: 404, error: 'クーポンが見つかりません' } as RedeemResult;
    }

    const decision = evaluateRedemption(actor, coupon, claim);
    if (!decision.allowed) {
      const response = REDEMPTION_ERRORS[decision.reason];
      return { ok: false, status: response.status, error: response.error } as RedeemResult;
    }

    tx.update(claimRef, {
      status: 'redeemed',
      redeemedAt: FieldValue.serverTimestamp(),
      redeemedBy: actor.type === 'organizer' ? 'organizer' : actor.exhibitorId,
    });
    tx.set(redemptionRef, {
      claimId,
      couponId: claim.couponId,
      exhibitorId: coupon.exhibitorId,
      memberId: claim.memberId,
      redeemedBy: actor.type === 'organizer' ? 'organizer' : actor.exhibitorId,
      redeemedAt: FieldValue.serverTimestamp(),
    });
    return { ok: true, claimId } as RedeemResult;
  });
}
