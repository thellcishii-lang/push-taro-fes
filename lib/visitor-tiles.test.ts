// lib/visitor-tiles.test.ts
// 来場者画面タイル列の組み立て（表示条件・並び順・補助行）と
// アコーディオン開閉の検証。
import { describe, expect, it } from 'vitest';
import {
  buildVisitorTiles,
  toggleTileSection,
  type VisitorTileInput,
} from './visitor-tiles';

const BASE: VisitorTileInput = {
  memberVisible: false,
  timetableCount: 0,
  mapAvailable: false,
  myClaimsCount: 0,
  couponsCount: 0,
  noticesCount: 0,
  chatAvailable: false,
  chatUnreadCount: 0,
  admissionQrEnabled: false,
  admissionQrStored: false,
  channelsAvailable: false,
  selectedChannelsCount: 0,
  infoPdfsCount: 0,
  linksCount: 0,
};

function ids(input: Partial<VisitorTileInput>): string[] {
  return buildVisitorTiles({ ...BASE, ...input }).map((tile) => tile.id);
}

describe('buildVisitorTiles', () => {
  it('何も無い登録前は言語と引き継ぎ・連携のタイルだけ', () => {
    expect(ids({})).toEqual(['language', 'link']);
  });

  it('登録前でもタイムテーブル・マップ・案内PDF・リンクは出る', () => {
    expect(
      ids({
        timetableCount: 12,
        mapAvailable: true,
        infoPdfsCount: 2,
        linksCount: 1,
      }),
    ).toEqual(['timetable', 'map', 'pdf', 'links', 'language', 'link']);
  });

  it('会員向けタイルは memberVisible のときだけ出る', () => {
    const data = {
      myClaimsCount: 1,
      couponsCount: 3,
      noticesCount: 2,
      admissionQrEnabled: true,
    };
    expect(ids(data)).toEqual(['language', 'link']);
    expect(ids({ ...data, memberVisible: true })).toEqual([
      'my-coupons',
      'catalog',
      'notices',
      'qr',
      'language',
      'link',
    ]);
  });

  it('件数が0のセクションは出ない', () => {
    expect(ids({ memberVisible: true, couponsCount: 0 })).toEqual([
      'language',
      'link',
    ]);
  });

  it('チャットタイルは chatAvailable のときだけ出るアクションタイル', () => {
    expect(ids({ chatAvailable: false })).toEqual(['language', 'link']);
    const tiles = buildVisitorTiles({
      ...BASE,
      chatAvailable: true,
      chatUnreadCount: 3,
    });
    const chat = tiles.find((tile) => tile.id === 'chat');
    expect(chat?.kind).toBe('action');
    expect(chat?.meta).toEqual({ type: 'unread', count: 3 });
    expect(tiles.map((tile) => tile.id)).toEqual(['chat', 'language', 'link']);
  });

  it('チャンネルタイルは channelsAvailable のときだけ出る', () => {
    expect(ids({ memberVisible: true })).toEqual(['language', 'link']);
    const tiles = buildVisitorTiles({
      ...BASE,
      memberVisible: true,
      channelsAvailable: true,
      selectedChannelsCount: 2,
    });
    expect(tiles.map((tile) => tile.id)).toEqual(['channels', 'language', 'link']);
    expect(tiles.find((t) => t.id === 'channels')?.meta).toEqual({
      type: 'selected',
      count: 2,
    });
  });

  it('補助行: 件数・QR保存状態が入る', () => {
    const tiles = buildVisitorTiles({
      ...BASE,
      memberVisible: true,
      myClaimsCount: 4,
      admissionQrEnabled: true,
      admissionQrStored: true,
    });
    expect(tiles.find((t) => t.id === 'my-coupons')?.meta).toEqual({
      type: 'count',
      count: 4,
    });
    expect(tiles.find((t) => t.id === 'qr')?.meta).toEqual({
      type: 'qrStored',
      stored: true,
    });
  });

  it('全条件が揃ったときの並び順（タイムテーブル・マップ先頭）', () => {
    expect(
      ids({
        memberVisible: true,
        timetableCount: 5,
        mapAvailable: true,
        myClaimsCount: 1,
        couponsCount: 1,
        noticesCount: 1,
        chatAvailable: true,
        admissionQrEnabled: true,
        channelsAvailable: true,
        infoPdfsCount: 1,
        linksCount: 1,
      }),
    ).toEqual([
      'timetable',
      'map',
      'my-coupons',
      'catalog',
      'notices',
      'chat',
      'qr',
      'channels',
      'pdf',
      'links',
      'language',
      'link',
    ]);
  });
});

describe('toggleTileSection', () => {
  it('閉じている状態で押すと開く', () => {
    expect(toggleTileSection(null, 'catalog')).toBe('catalog');
  });

  it('開いているタイルをもう一度押すと閉じる', () => {
    expect(toggleTileSection('catalog', 'catalog')).toBeNull();
  });

  it('別のタイルを押すと開くタイルが切り替わる（同時に1つだけ）', () => {
    expect(toggleTileSection('catalog', 'notices')).toBe('notices');
  });
});
