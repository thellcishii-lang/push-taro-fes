// lib/event-chat-settings.ts
// Push-taro EVENT のチャット設定モデル（events/{eventId} の chat 項目）。
//
// 初詣の siteSettings.chat（lib/event-site.ts の SiteChatSettings）を
// EVENT 向けに適応したもの。EVENT には特設サイトが無く、来場者画面は
// 会場 QR から入るアプリ画面だけのため、表示トグルは来場者画面用
// （displayApp）の1つに絞る。出店者・主催者の画面は相手ペアごとの
// 機能トグルで出し分ける。
//
// 3層構造: マスター（enabled）／表示（displayApp =「画面を出す」）／
// 機能（相手ペアごとのオンオフ）。表示と機能は連動確認の対象:
// 画面を出すのに機能が全部オフなら、管理画面は「チャットがオンに
// なりますが良いですか」の確認を出し、OK で機能も同時にオンにする
// （UI 側の振る舞い。ここは値の保持だけ）。

/** 来場者↔出店者チャットの出し方。 */
export type ShopChatMode = 'off' | 'free' | 'paid';

export interface EventChatSettings {
  /** マスター: チャット全体のオン／オフ */
  enabled: boolean;
  /** 来場者画面にチャットボタンを出す */
  displayApp: boolean;
  /** 来場者↔主催者（問い合わせチャット） */
  inquiryEnabled: boolean;
  /** イベント全体のオープンチャット */
  openEnabled: boolean;
  /** 来場者↔出店者（出店者の問い合わせチャット）の出し方 */
  shopMode: ShopChatMode;
  /** 有料時の金額（円・税別。イベント期間一括）。paid のときだけ意味を持つ */
  shopChatPrice: number | null;
  /** 出店者のオープンチャット */
  shopOpenEnabled: boolean;
  /** 出店者↔主催者（専用チャット） */
  organizerShopEnabled: boolean;
  /** 主催者の AI による自動返信を許可する（チャット用 AI キー経由） */
  aiAutoReply: boolean;
  /**
   * 主催者の「ひとこと」（LINE のステータスメッセージ相当）。
   * チャットのトーク一覧で主催者の行に出す。主催者が管理画面の
   * チャット設定で書く。未設定（旧ドキュメント）は空文字。
   */
  organizerComment: string;
  /**
   * 主催者のチャットアイコン画像 URL。チャットで主催者の発言や
   * トーク一覧の主催者の行に相手へ出す。主催者がチャット画面で
   * 設定する。未設定（旧ドキュメント）は null で、表示側は
   * 既定の絵文字（🎪）に倒す。
   */
  organizerIconUrl: string | null;
}

/** 主催者のひとことの最大文字数（トーク一覧の1行に収まる長さ）。 */
export const MAX_ORGANIZER_COMMENT_LENGTH = 60;

/** 出店者のひとこと（chatComment）の最大文字数。主催者と同じ。 */
export const MAX_SHOP_CHAT_COMMENT_LENGTH = 60;

/**
 * ひとことの保存時検証（純粋関数）。前後の空白と改行を除き、
 * 上限を超えたらエラー。未指定は空文字。
 */
/**
 * 出店者のひとこと（chatComment）の保存時検証（純粋関数）。
 * 主催者のひとことと同じ規則（前後の空白と改行を除き、上限を超えたら
 * エラー）。未指定は空文字。
 */
export function validateShopChatComment(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('ひとことの形式が不正です');
  }
  const comment = input.trim().replace(/\s*\n\s*/g, ' ');
  if (comment.length > MAX_SHOP_CHAT_COMMENT_LENGTH) {
    throw new Error(
      `ひとことは${MAX_SHOP_CHAT_COMMENT_LENGTH}文字以内で入力してください`,
    );
  }
  return comment;
}

export function normalizeOrganizerComment(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('ひとことの形式が不正です');
  }
  const comment = input.trim().replace(/\s*\n\s*/g, ' ');
  if (comment.length > MAX_ORGANIZER_COMMENT_LENGTH) {
    throw new Error(
      `ひとことは${MAX_ORGANIZER_COMMENT_LENGTH}文字以内で入力してください`,
    );
  }
  return comment;
}

/** 読み取り用: ひとこと。壊れた値は空文字に倒す。 */
export function parseOrganizerComment(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .replace(/\s*\n\s*/g, ' ')
    .slice(0, MAX_ORGANIZER_COMMENT_LENGTH);
}

/**
 * 保存時検証: チャットアイコン画像 URL（任意）。
 * 未指定・空は「アイコンなし」（null）。値がある場合はチャット画像と
 * 同じ規則（https の文字列・長さ上限）で検証する。
 */
export function normalizeOrganizerIconUrl(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'string') {
    throw new Error('アイコン画像の形式が不正です');
  }
  const url = input.trim();
  if (!url) return null;
  if (!url.startsWith('https://') || url.length > 2048) {
    throw new Error('アイコン画像の形式が不正です');
  }
  return url;
}

/** 読み取り用: チャットアイコン画像 URL。壊れた値は null に倒す。 */
export function parseOrganizerIconUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  if (!value.startsWith('https://') || value.length > 2048) return null;
  return value;
}

/** 有料チャットの金額の下限・上限（円）。出店者課金の金額範囲に合わせる。 */
export const MIN_SHOP_CHAT_PRICE = 50;
export const MAX_SHOP_CHAT_PRICE = 1_000_000;

/** チャット設定の初期値（全オフ）。 */
export function emptyEventChatSettings(): EventChatSettings {
  return {
    enabled: false,
    displayApp: false,
    inquiryEnabled: false,
    openEnabled: false,
    shopMode: 'off',
    shopChatPrice: null,
    shopOpenEnabled: false,
    organizerShopEnabled: false,
    aiAutoReply: false,
    organizerComment: '',
    organizerIconUrl: null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

const SHOP_CHAT_MODES: readonly ShopChatMode[] = ['off', 'free', 'paid'];

function normalizeShopChatPrice(input: unknown): number | null {
  if (input === undefined || input === null) return null;
  if (
    typeof input !== 'number' ||
    !Number.isInteger(input) ||
    input < MIN_SHOP_CHAT_PRICE ||
    input > MAX_SHOP_CHAT_PRICE
  ) {
    throw new Error(
      `チャットの金額は${MIN_SHOP_CHAT_PRICE}円〜${MAX_SHOP_CHAT_PRICE}円の整数で指定してください`,
    );
  }
  return input;
}

function parseShopChatPrice(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_SHOP_CHAT_PRICE &&
    value <= MAX_SHOP_CHAT_PRICE
    ? value
    : null;
}

/** 保存時検証: チャット設定（不正なら throw）。 */
export function normalizeEventChatSettings(input: unknown): EventChatSettings {
  if (input === undefined || input === null) return emptyEventChatSettings();
  const record = asRecord(input);
  if (!record) throw new Error('チャット設定の形式が不正です');
  const bool = (value: unknown, label: string): boolean => {
    if (value === undefined || value === null) return false;
    if (typeof value !== 'boolean') {
      throw new Error(`${label}の形式が不正です`);
    }
    return value;
  };
  const shopMode = record.shopMode ?? 'off';
  if (!SHOP_CHAT_MODES.includes(shopMode as ShopChatMode)) {
    throw new Error('出店者チャットの設定が不正です');
  }
  const shopChatPrice = normalizeShopChatPrice(record.shopChatPrice);
  if (shopMode === 'paid' && shopChatPrice === null) {
    throw new Error('有料チャットの金額を入力してください');
  }
  return {
    enabled: bool(record.enabled, 'チャットのオンオフ'),
    displayApp: bool(record.displayApp, '来場者画面表示'),
    inquiryEnabled: bool(record.inquiryEnabled, '問い合わせチャット'),
    openEnabled: bool(record.openEnabled, 'オープンチャット'),
    shopMode: shopMode as ShopChatMode,
    shopChatPrice,
    shopOpenEnabled: bool(record.shopOpenEnabled, '出店者オープンチャット'),
    organizerShopEnabled: bool(
      record.organizerShopEnabled,
      '出店者とのチャット',
    ),
    aiAutoReply: bool(record.aiAutoReply, 'AI自動返信'),
    organizerComment: normalizeOrganizerComment(record.organizerComment),
    organizerIconUrl: normalizeOrganizerIconUrl(record.organizerIconUrl),
  };
}

/** 読み取り用: チャット設定。壊れた値は既定（オフ側）に倒す。 */
export function parseEventChatSettings(value: unknown): EventChatSettings {
  const record = asRecord(value);
  if (!record) return emptyEventChatSettings();
  const shopMode = SHOP_CHAT_MODES.includes(record.shopMode as ShopChatMode)
    ? (record.shopMode as ShopChatMode)
    : 'off';
  return {
    enabled: record.enabled === true,
    displayApp: record.displayApp === true,
    inquiryEnabled: record.inquiryEnabled === true,
    openEnabled: record.openEnabled === true,
    shopMode,
    shopChatPrice: parseShopChatPrice(record.shopChatPrice),
    shopOpenEnabled: record.shopOpenEnabled === true,
    organizerShopEnabled: record.organizerShopEnabled === true,
    aiAutoReply: record.aiAutoReply === true,
    organizerComment: parseOrganizerComment(record.organizerComment),
    organizerIconUrl: parseOrganizerIconUrl(record.organizerIconUrl),
  };
}

/** 機能（相手ペア・ルーム）のどれかがオンかどうか。 */
export function chatAnyFunctionOn(chat: EventChatSettings): boolean {
  return (
    chat.inquiryEnabled ||
    chat.openEnabled ||
    chat.shopMode !== 'off' ||
    chat.shopOpenEnabled ||
    chat.organizerShopEnabled
  );
}

/** 来場者画面にチャットボタンを出せる状態か（マスター＋表示＋機能）。 */
export function eventChatVisible(chat: EventChatSettings): boolean {
  return chat.enabled && chat.displayApp && chatAnyFunctionOn(chat);
}
