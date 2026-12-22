// lib/visitor-tiles.ts
// 来場者画面の上部タイル列の組み立てと開閉状態の純粋ロジック。
//
// タイルは2種類: 押すとタイル列の下に中身が展開する「セクション」
// タイルと、その場で動作する「アクション」タイル（チャットは
// オーバーレイを開く）。セクションはアコーディオン式で、同時に
// 開けるのは1つだけ（開いているタイルをもう一度押すと閉じる）。
//
// FES の機能に合わせた適応: EVENT の並び（取得済みクーポン→
// カタログ→お知らせ→チャット→入場QR→案内PDF→リンク→言語）に、
// FES 固有のタイムテーブル・会場マップ・配信チャンネルを足す。
// タイムテーブルとマップは FES の中心機能なので先頭に置き、
// 登録前から見せる（従来の表示と同じ）。チャンネルは登録後の
// 変更用で、登録時の選択は登録カードの中に残す。チャットは
// お知らせの次（2026-12-17 の推し案、石井さん承認済み）。
// 表示条件の判定と並び順はこのファイルが持ち、画面は描画だけを行う。

import type { UiTextKey } from './ui-text';

/** タイルの識別子。セクションタイルの開閉キーも兼ねる。 */
export type VisitorTileId =
  | 'timetable'
  | 'map'
  | 'my-coupons'
  | 'catalog'
  | 'notices'
  | 'chat'
  | 'qr'
  | 'channels'
  | 'pdf'
  | 'links'
  | 'language'
  | 'link';

/** タイルの補助行の種類。文言の組み立ては画面側（言語辞書）が行う。 */
export type VisitorTileMeta =
  | { type: 'count'; count: number }
  | { type: 'unread'; count: number }
  | { type: 'selected'; count: number }
  | { type: 'qrStored'; stored: boolean }
  | { type: 'none' };

export interface VisitorTile {
  id: VisitorTileId;
  /** 'section' は展開、'action' はその場で動作（チャットを開く等）。 */
  kind: 'section' | 'action';
  /** タイル上部の絵文字アイコン。 */
  icon: string;
  /** ラベルの言語辞書キー（lib/ui-text.ts）。 */
  labelKey: UiTextKey;
  meta: VisitorTileMeta;
}

/** タイルの表示判定に必要な画面側の状態。 */
export interface VisitorTileInput {
  /**
   * 会員向けセクションが見える状態か（ログイン済みで、登録中または
   * 登録完了）。登録前の画面では会員向けタイルは出さない。
   */
  memberVisible: boolean;
  /** タイムテーブルの件数。 */
  timetableCount: number;
  /** 会場マップが設定されているか。 */
  mapAvailable: boolean;
  /** 取得済みクーポンの件数。 */
  myClaimsCount: number;
  /** クーポンカタログの件数。 */
  couponsCount: number;
  /** お知らせの件数。 */
  noticesCount: number;
  /**
   * チャット入口を出せる状態か（登録完了＋チャット表示オン）。
   * フローティングボタンの表示条件と同じ。
   */
  chatAvailable: boolean;
  /** チャットの未読件数（補助行のバッジ表示用）。 */
  chatUnreadCount: number;
  /** 入場用QRが有効か（memberVisible のときだけタイルになる）。 */
  admissionQrEnabled: boolean;
  /** 入場用QRを保存済みか（補助行の表示用）。 */
  admissionQrStored: boolean;
  /**
   * チャンネル変更タイルを出せる状態か（登録完了＋チャンネル有り）。
   * 登録時の選択は登録カードの中に残すため、登録中は出さない。
   */
  channelsAvailable: boolean;
  /** 選択中のチャンネル件数（補助行の表示用）。 */
  selectedChannelsCount: number;
  /** 案内PDFの件数。 */
  infoPdfsCount: number;
  /** 主催者リンクの件数。 */
  linksCount: number;
}

/**
 * 表示するタイルを並び順で返す。
 *
 * 並びは「タイムテーブル→会場マップ→取得済みクーポン→カタログ→
 * お知らせ→チャット→入場用QR→チャンネル→案内（PDF・リンク）→言語」
 * （2026-12-17 の推し案、石井さん承認済み）。
 * 言語タイルは常時出す（登録前でも言語を切り替えられるように）。
 * タイムテーブル・マップ・案内PDF・主催者リンクも登録前から見える
 * （従来の表示と同じ）。
 */
export function buildVisitorTiles(input: VisitorTileInput): VisitorTile[] {
  const tiles: VisitorTile[] = [];
  if (input.timetableCount > 0) {
    tiles.push({
      id: 'timetable',
      kind: 'section',
      icon: '🕐',
      labelKey: 'timetableTitle',
      meta: { type: 'count', count: input.timetableCount },
    });
  }
  if (input.mapAvailable) {
    tiles.push({
      id: 'map',
      kind: 'section',
      icon: '🗺️',
      labelKey: 'mapTitle',
      meta: { type: 'none' },
    });
  }
  if (input.memberVisible && input.myClaimsCount > 0) {
    tiles.push({
      id: 'my-coupons',
      kind: 'section',
      icon: '🎫',
      labelKey: 'myCouponsTitle',
      meta: { type: 'count', count: input.myClaimsCount },
    });
  }
  if (input.memberVisible && input.couponsCount > 0) {
    tiles.push({
      id: 'catalog',
      kind: 'section',
      icon: '🎟️',
      labelKey: 'catalogTitle',
      meta: { type: 'count', count: input.couponsCount },
    });
  }
  if (input.memberVisible && input.noticesCount > 0) {
    tiles.push({
      id: 'notices',
      kind: 'section',
      icon: '📢',
      labelKey: 'noticesTitle',
      meta: { type: 'count', count: input.noticesCount },
    });
  }
  if (input.chatAvailable) {
    tiles.push({
      id: 'chat',
      kind: 'action',
      icon: '💬',
      labelKey: 'chatTitle',
      meta: { type: 'unread', count: input.chatUnreadCount },
    });
  }
  if (input.memberVisible && input.admissionQrEnabled) {
    tiles.push({
      id: 'qr',
      kind: 'section',
      icon: '🔳',
      labelKey: 'admissionQrTitle',
      meta: { type: 'qrStored', stored: input.admissionQrStored },
    });
  }
  if (input.channelsAvailable) {
    tiles.push({
      id: 'channels',
      kind: 'section',
      icon: '📡',
      labelKey: 'channelsTitle',
      meta: { type: 'selected', count: input.selectedChannelsCount },
    });
  }
  if (input.infoPdfsCount > 0) {
    tiles.push({
      id: 'pdf',
      kind: 'section',
      icon: '📄',
      labelKey: 'infoTitle',
      meta: { type: 'count', count: input.infoPdfsCount },
    });
  }
  if (input.linksCount > 0) {
    tiles.push({
      id: 'links',
      kind: 'section',
      icon: '🔗',
      labelKey: 'linksTitle',
      meta: { type: 'count', count: input.linksCount },
    });
  }
  tiles.push({
    id: 'language',
    kind: 'section',
    icon: '🌐',
    labelKey: 'language',
    meta: { type: 'none' },
  });
  // 引き継ぎ・連携も常時出す（新しい端末・登録前でも引き継ぎの
  // 入口に届くように。2026-12-21 E2E で独立タイル化）
  tiles.push({
    id: 'link',
    kind: 'section',
    icon: '🔐',
    labelKey: 'linkTileTitle',
    meta: { type: 'none' },
  });
  return tiles;
}

/**
 * アコーディオン式の開閉。開いているタイルをもう一度押すと閉じ、
 * 別のタイルを押すと今のものが閉じて新しいものが開く。
 */
export function toggleTileSection(
  current: VisitorTileId | null,
  key: VisitorTileId,
): VisitorTileId | null {
  return current === key ? null : key;
}
