// lib/event-lp-page.ts
// LP風ページ（pageStyle: 'lp'）のスロット（構造化項目）の型と検証。
//
// 出店者ページを「自由文1欄」ではなく、AI が埋めるスロットの
// 組み合わせで作るためのデータモデル（初詣 #142 の店舗側のみ移植）。
// FES には広告主の /me/ad が無いため、広告主スロットは作らない
// （店舗スロットだけ）。保存先は出店者ドキュメントのトップレベル項目
// `lpPage`（chatComment / chatIconUrl と同じ並び）。
//
// 形（正本）:
//   ExhibitorLpPage {
//     catchCopy: string,        // キャッチコピー
//     shop: ShopLpSlots,        // 店舗スロット
//   }
// 何も入っていない（キャッチもスロットも空）場合は lpPage 自体を null
// に倒す（未設定の旧ドキュメントと同じ扱い）。
//
// - parseLpPage: 保存済みデータの読み取り用（寛容）。壊れた項目は落とし、
//   上限で切り、https でない画像は外す。
// - normalizeLpPageInput: AI編集APIの入力検証（厳密）。上限超過・不正な
//   価格・https でない画像は日本語エラーで弾く。中身の無い項目
//   （名前の無いメニュー等）は落とす。
// - missingLpSlots: LP風で公開するために必須のスロットの不足一覧。
//   pageStyle を 'lp' にする API のゲートと、AI への不足提示に使う。
//   主写真（imageUrl）は lpPage の外（既存のプロフィール写真）で扱う
//   ため、ここでは必須に含めない（初詣と同じく主写真はゲート外）。
//
// クーポンの価格表示はクーポン自体に価格項目を持たせない方針のため、
// メニューの price（元価格）と couponPrice（クーポン適用後価格）の
// 組から導く（lpCouponPricePair）。

/** LPスロットの上限（件数・文字数・価格）。 */
export const LP_PAGE_LIMITS = {
  catchCopy: 80,
  menuItems: 12,
  menuItemName: 40,
  menuItemDescription: 200,
  menuItemBadge: 20,
  sellingPoints: 3,
  sellingPointTitle: 30,
  sellingPointText: 80,
  storyQuote: 120,
  storyBody: 600,
  storyOwnerName: 40,
  shopInfoField: 200,
  galleryImages: 6,
  priceMax: 1_000_000,
} as const;

/** メニュー1品（商品名・説明・価格・クーポン適用後価格・写真・バッジ）。 */
export interface LpMenuItem {
  name: string;
  description: string;
  /** 元価格（円）。未設定は null。 */
  price: number | null;
  /** クーポン適用後の価格（円）。未設定は null。price 以下。 */
  couponPrice: number | null;
  imageUrl: string | null;
  /** 「人気No.1」等の短いバッジ。未設定は空文字。 */
  badge: string;
}

/** こだわり・売りポイント1点（見出し＋一言）。 */
export interface LpSellingPoint {
  title: string;
  text: string;
}

/** 店舗情報（営業時間・出店場所・アクセス・支払い・期間）。 */
export interface LpShopInfo {
  hours: string;
  location: string;
  access: string;
  payment: string;
  period: string;
}

/** 店主のストーリー（一言引用・紹介文・店主名・写真）。 */
export interface LpStory {
  quote: string;
  body: string;
  ownerName: string;
  imageUrl: string | null;
}

/** 店舗のLPスロット。catchCopy はトップレベル共通。 */
export interface ShopLpSlots {
  sellingPoints: LpSellingPoint[];
  menuItems: LpMenuItem[];
  story: LpStory | null;
  galleryImages: string[];
  shopInfo: LpShopInfo;
}

/** LP風ページのスロット一式（出店者ドキュメントの `lpPage`）。 */
export interface ExhibitorLpPage {
  catchCopy: string;
  shop: ShopLpSlots;
}

/** ページの表示方式。'lp' は LP風スロット表示、それ以外は従来表示。 */
export type ExhibitorPageStyle = 'standard' | 'lp';

export function parsePageStyle(value: unknown): ExhibitorPageStyle {
  return value === 'lp' ? 'lp' : 'standard';
}

export function emptyShopLpSlots(): ShopLpSlots {
  return {
    sellingPoints: [],
    menuItems: [],
    story: null,
    galleryImages: [],
    shopInfo: { hours: '', location: '', access: '', payment: '', period: '' },
  };
}

// ─── 読み取り用ヘルパー（寛容） ───

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function parseHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  return url.startsWith('https://') ? url : null;
}

function parsePrice(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

function parseMenuItems(value: unknown): LpMenuItem[] {
  if (!Array.isArray(value)) return [];
  const items: LpMenuItem[] = [];
  for (const entry of value) {
    if (items.length >= LP_PAGE_LIMITS.menuItems) break;
    if (!isRecord(entry)) continue;
    const name = parseText(entry.name, LP_PAGE_LIMITS.menuItemName);
    if (!name) continue;
    const price = parsePrice(entry.price);
    let couponPrice = parsePrice(entry.couponPrice);
    if (price !== null && couponPrice !== null && couponPrice > price) {
      couponPrice = null;
    }
    items.push({
      name,
      description: parseText(
        entry.description,
        LP_PAGE_LIMITS.menuItemDescription,
      ),
      price,
      couponPrice,
      imageUrl: parseHttpsUrl(entry.imageUrl),
      badge: parseText(entry.badge, LP_PAGE_LIMITS.menuItemBadge),
    });
  }
  return items;
}

function parseSellingPoints(value: unknown): LpSellingPoint[] {
  if (!Array.isArray(value)) return [];
  const points: LpSellingPoint[] = [];
  for (const entry of value) {
    if (points.length >= LP_PAGE_LIMITS.sellingPoints) break;
    if (!isRecord(entry)) continue;
    const title = parseText(entry.title, LP_PAGE_LIMITS.sellingPointTitle);
    const text = parseText(entry.text, LP_PAGE_LIMITS.sellingPointText);
    if (!title && !text) continue;
    points.push({ title, text });
  }
  return points;
}

function parseStory(value: unknown): LpStory | null {
  if (!isRecord(value)) return null;
  const story: LpStory = {
    quote: parseText(value.quote, LP_PAGE_LIMITS.storyQuote),
    body: parseText(value.body, LP_PAGE_LIMITS.storyBody),
    ownerName: parseText(value.ownerName, LP_PAGE_LIMITS.storyOwnerName),
    imageUrl: parseHttpsUrl(value.imageUrl),
  };
  if (!story.quote && !story.body && !story.ownerName && !story.imageUrl) {
    return null;
  }
  return story;
}

function parseShopInfo(value: unknown): LpShopInfo {
  const record = isRecord(value) ? value : {};
  const max = LP_PAGE_LIMITS.shopInfoField;
  return {
    hours: parseText(record.hours, max),
    location: parseText(record.location, max),
    access: parseText(record.access, max),
    payment: parseText(record.payment, max),
    period: parseText(record.period, max),
  };
}

function parseGalleryImages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const images: string[] = [];
  for (const entry of value) {
    if (images.length >= LP_PAGE_LIMITS.galleryImages) break;
    const url = parseHttpsUrl(entry);
    if (!url || images.includes(url)) continue;
    images.push(url);
  }
  return images;
}

function parseShopSlots(value: unknown): ShopLpSlots {
  const record = isRecord(value) ? value : {};
  return {
    sellingPoints: parseSellingPoints(record.sellingPoints),
    menuItems: parseMenuItems(record.menuItems),
    story: parseStory(record.story),
    galleryImages: parseGalleryImages(record.galleryImages),
    shopInfo: parseShopInfo(record.shopInfo),
  };
}

/** 店舗スロットに何か中身があるか（純粋関数）。 */
export function hasShopLpContent(lp: ExhibitorLpPage | null | undefined): boolean {
  const shop = lp?.shop;
  if (!shop) return false;
  return (
    shop.menuItems.length > 0 ||
    shop.sellingPoints.length > 0 ||
    shop.story !== null ||
    shop.galleryImages.length > 0 ||
    Object.values(shop.shopInfo).some((v) => v.trim() !== '')
  );
}

/**
 * 保存済みのLPスロットを読み取り用に整える（純粋関数・テスト対象。寛容）。
 * 形式が違う項目は落とし、件数・文字数は上限で切り、価格は有限の
 * 0以上だけ残し（不正は null）、画像URLは https のみ残す。
 * 使える中身が何も無ければ lpPage 自体を null に倒す（未設定と同じ）。
 * catchCopy がトップレベルに無い場合は、shop 内の catchCopy も拾う
 * （旧い書き方への寛容）。
 */
export function parseLpPage(value: unknown): ExhibitorLpPage | null {
  if (!isRecord(value)) return null;
  let catchCopy = parseText(value.catchCopy, LP_PAGE_LIMITS.catchCopy);
  if (!catchCopy && isRecord(value.shop)) {
    catchCopy = parseText(value.shop.catchCopy, LP_PAGE_LIMITS.catchCopy);
  }
  const lp: ExhibitorLpPage = {
    catchCopy,
    shop: parseShopSlots(value.shop),
  };
  if (!lp.catchCopy && !hasShopLpContent(lp)) {
    return null;
  }
  return lp;
}

// ─── 入力検証（厳密） ───

function strictText(value: unknown, label: string, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new Error(`${label}の形式が不正です`);
  }
  const text = value.trim();
  if (text.length > max) {
    throw new Error(`${label}は${max}文字以内で入力してください`);
  }
  return text;
}

function strictHttpsUrl(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`${label}の形式が不正です`);
  }
  const url = value.trim();
  if (!url) return null;
  if (!url.startsWith('https://')) {
    throw new Error(`${label}は https:// で始まるものを入力してください`);
  }
  return url;
}

function strictPrice(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && !value.trim()) return null;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > LP_PAGE_LIMITS.priceMax
  ) {
    throw new Error(
      `${label}は0以上${LP_PAGE_LIMITS.priceMax.toLocaleString('ja-JP')}円以下の整数で入力してください`,
    );
  }
  return value;
}

function strictArray(
  value: unknown,
  label: string,
  max: number,
): Record<string, unknown>[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`${label}の形式が不正です`);
  }
  if (value.length > max) {
    throw new Error(`${label}は${max}件までです`);
  }
  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw new Error(`${label}の形式が不正です`);
    }
    return entry;
  });
}

function normalizeMenuItems(value: unknown): LpMenuItem[] {
  const items: LpMenuItem[] = [];
  for (const entry of strictArray(value, 'メニュー', LP_PAGE_LIMITS.menuItems)) {
    const name = strictText(entry.name, 'メニューの名前', LP_PAGE_LIMITS.menuItemName);
    const description = strictText(
      entry.description,
      'メニューの説明',
      LP_PAGE_LIMITS.menuItemDescription,
    );
    const price = strictPrice(entry.price, 'メニューの価格');
    const couponPrice = strictPrice(entry.couponPrice, 'クーポン適用後の価格');
    if (price !== null && couponPrice !== null && couponPrice > price) {
      throw new Error('クーポン適用後の価格は元の価格以下で入力してください');
    }
    const imageUrl = strictHttpsUrl(entry.imageUrl, 'メニューの画像URL');
    const badge = strictText(entry.badge, 'メニューのバッジ', LP_PAGE_LIMITS.menuItemBadge);
    if (!name) continue;
    items.push({ name, description, price, couponPrice, imageUrl, badge });
  }
  return items;
}

function normalizeSellingPoints(value: unknown): LpSellingPoint[] {
  const points: LpSellingPoint[] = [];
  for (const entry of strictArray(
    value,
    'こだわり',
    LP_PAGE_LIMITS.sellingPoints,
  )) {
    const title = strictText(
      entry.title,
      'こだわりの見出し',
      LP_PAGE_LIMITS.sellingPointTitle,
    );
    const text = strictText(
      entry.text,
      'こだわりの一言',
      LP_PAGE_LIMITS.sellingPointText,
    );
    if (!title && !text) continue;
    points.push({ title, text });
  }
  return points;
}

function normalizeStory(value: unknown): LpStory | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) {
    throw new Error('店主ストーリーの形式が不正です');
  }
  const story: LpStory = {
    quote: strictText(value.quote, '店主の一言', LP_PAGE_LIMITS.storyQuote),
    body: strictText(value.body, '店主ストーリーの本文', LP_PAGE_LIMITS.storyBody),
    ownerName: strictText(
      value.ownerName,
      '店主の名前',
      LP_PAGE_LIMITS.storyOwnerName,
    ),
    imageUrl: strictHttpsUrl(value.imageUrl, '店主ストーリーの画像URL'),
  };
  if (!story.quote && !story.body && !story.ownerName && !story.imageUrl) {
    return null;
  }
  return story;
}

function normalizeShopInfo(value: unknown): LpShopInfo {
  if (value === undefined || value === null) {
    return { hours: '', location: '', access: '', payment: '', period: '' };
  }
  if (!isRecord(value)) {
    throw new Error('店舗情報の形式が不正です');
  }
  const max = LP_PAGE_LIMITS.shopInfoField;
  return {
    hours: strictText(value.hours, '営業時間', max),
    location: strictText(value.location, '出店場所', max),
    access: strictText(value.access, 'アクセス', max),
    payment: strictText(value.payment, '支払い方法', max),
    period: strictText(value.period, '出店期間', max),
  };
}

function normalizeGalleryImages(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error('ギャラリー画像の形式が不正です');
  }
  if (value.length > LP_PAGE_LIMITS.galleryImages) {
    throw new Error(`ギャラリー画像は${LP_PAGE_LIMITS.galleryImages}枚までです`);
  }
  const images: string[] = [];
  for (const entry of value) {
    const url = strictHttpsUrl(entry, 'ギャラリー画像のURL');
    if (!url) continue;
    if (!images.includes(url)) images.push(url);
  }
  return images;
}

function normalizeShopSlots(value: unknown): ShopLpSlots {
  if (value === undefined || value === null) return emptyShopLpSlots();
  if (!isRecord(value)) {
    throw new Error('LPページの形式が不正です');
  }
  return {
    sellingPoints: normalizeSellingPoints(value.sellingPoints),
    menuItems: normalizeMenuItems(value.menuItems),
    story: normalizeStory(value.story),
    galleryImages: normalizeGalleryImages(value.galleryImages),
    shopInfo: normalizeShopInfo(value.shopInfo),
  };
}

/**
 * LPスロットの入力を検証する（純粋関数・テスト対象。書き込み用で厳密）。
 * 形は ExhibitorLpPage（catchCopy はトップレベル、スロットは shop の中）。
 * shop が無く、スロット項目がトップレベルに直接ある場合はそちらも読む
 * （AIの書き方への寛容）。null は「LPスロットなし」に正規化する
 * （クリア用）。件数超過・文字数超過・価格の不正（整数でない・範囲外・
 * 割引の逆転）・https でない画像URLは日本語エラーで弾く。中身の無い
 * 項目（名前の無いメニュー等）は落とす。使える中身が何も無ければ
 * null を返す。
 */
export function normalizeLpPageInput(
  input: unknown,
): ExhibitorLpPage | null {
  if (input === undefined || input === null) return null;
  if (!isRecord(input)) {
    throw new Error('LPページの形式が不正です');
  }
  const branch = input.shop !== undefined ? input.shop : input;
  const branchRecord = isRecord(branch) ? branch : null;
  const catchCopy = strictText(
    input.catchCopy !== undefined
      ? input.catchCopy
      : branchRecord?.catchCopy,
    'キャッチコピー',
    LP_PAGE_LIMITS.catchCopy,
  );
  const lp: ExhibitorLpPage = {
    catchCopy,
    shop: normalizeShopSlots(branch),
  };
  if (!lp.catchCopy && !hasShopLpContent(lp)) {
    return null;
  }
  return lp;
}

// ─── 表示・必須判定のヘルパー ───

/**
 * クーポンの価格表示に使う「元価格→クーポン適用後価格」の組
 * （純粋関数）。元価格とクーポン価格の両方が入った最初のメニューを
 * 返す。無ければ null（価格表示なし）。
 */
export function lpCouponPricePair(
  menuItems: LpMenuItem[],
): { price: number; couponPrice: number } | null {
  for (const item of menuItems) {
    if (item.price !== null && item.couponPrice !== null) {
      return { price: item.price, couponPrice: item.couponPrice };
    }
  }
  return null;
}

/**
 * LP風で公開するために必須のスロットの不足一覧（純粋関数・日本語ラベル）。
 * 店舗: キャッチコピー、価格つきメニュー1件以上、営業時間、出店場所。
 * 主写真（imageUrl）は必須に含めない。不足が無ければ空配列。
 * AI はこの一覧を見て不足分を本人に質問する。
 */
export function missingLpSlots(
  lp: ExhibitorLpPage | null | undefined,
): string[] {
  const missing: string[] = [];
  if (!lp?.catchCopy?.trim()) missing.push('キャッチコピー');
  const shop = lp?.shop;
  if (!shop?.menuItems.some((item) => item.price !== null)) {
    missing.push('メニュー・価格');
  }
  if (!shop?.shopInfo.hours.trim()) missing.push('営業時間');
  if (!shop?.shopInfo.location.trim()) missing.push('出店場所');
  return missing;
}

/** 'lp' 化の必須ゲート不足を表すエラー（API が 400 + lpMissing に変換する）。 */
export class LpGateError extends Error {
  readonly lpMissing: string[];
  constructor(lpMissing: string[]) {
    super(
      `LP風ページで公開するには必須項目が不足しています: ${lpMissing.join('、')}`,
    );
    this.name = 'LpGateError';
    this.lpMissing = lpMissing;
  }
}

export interface LpPatch {
  imageUrl?: string | null;
  lpPage?: ExhibitorLpPage | null;
  pageStyle?: ExhibitorPageStyle;
}

/**
 * API のリクエストボディから LP 関連の更新分を取り出す（純粋関数）。
 * lpPage / pageStyle / imageUrl のいずれも無ければ空オブジェクトを返す
 * （LP に触れない更新）。検証エラーは Error、'lp' 化の必須不足は
 * LpGateError で投げる。現在の lpPage は、lpPage を送らず pageStyle
 * だけ 'lp' にする場合のゲート判定に使う。
 */
export function resolveLpPatch(
  body: Record<string, unknown>,
  currentLpPage: ExhibitorLpPage | null,
): LpPatch {
  const patch: LpPatch = {};
  if (body.imageUrl !== undefined) {
    patch.imageUrl = strictHttpsUrl(body.imageUrl, '主写真の画像URL');
  }
  if (body.lpPage !== undefined) {
    patch.lpPage = normalizeLpPageInput(body.lpPage);
  }
  if (body.pageStyle !== undefined) {
    if (body.pageStyle !== 'lp' && body.pageStyle !== 'standard') {
      throw new Error('pageStyle は lp または standard で指定してください');
    }
    patch.pageStyle = body.pageStyle;
  }
  if (patch.pageStyle === 'lp') {
    const effectiveLp =
      patch.lpPage !== undefined ? patch.lpPage : currentLpPage;
    const missing = missingLpSlots(effectiveLp);
    if (missing.length > 0) {
      throw new LpGateError(missing);
    }
  }
  return patch;
}

/**
 * LP風表示にするかどうか（純粋関数）。
 * pageStyle が 'lp' のとき、またはスロット入力があるときに LP表示。
 */
export function shouldRenderShopLp(
  pageStyle: ExhibitorPageStyle,
  lp: ExhibitorLpPage | null | undefined,
): boolean {
  if (!lp) return false;
  return pageStyle === 'lp' || hasShopLpContent(lp) || lp.catchCopy.trim() !== '';
}
