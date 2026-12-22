// lib/event-lp-page.test.ts
// LP風ページのスロット検証: 読み取りの寛容さ、入力の厳密さ、
// 'lp' 化の必須ゲート（主写真はゲート外）を固定する。
import { describe, expect, it } from 'vitest';
import {
  LpGateError,
  hasShopLpContent,
  lpCouponPricePair,
  missingLpSlots,
  normalizeLpPageInput,
  parseLpPage,
  resolveLpPatch,
  shouldRenderShopLp,
} from './event-lp-page';

const FULL_LP = {
  catchCopy: '焼きたてを、ステージの合間に',
  shop: {
    sellingPoints: [{ title: '炭火焼き', text: '注文を受けてから焼きます' }],
    menuItems: [
      {
        name: '焼きそば',
        description: '特製ソース',
        price: 800,
        couponPrice: 600,
        imageUrl: 'https://example.com/yakisoba.jpg',
        badge: '人気No.1',
      },
    ],
    story: { quote: '屋台歴20年', body: '本文', ownerName: '店主', imageUrl: null },
    galleryImages: ['https://example.com/g1.jpg'],
    shopInfo: {
      hours: '10:00-20:00',
      location: 'フードエリア A-3',
      access: '',
      payment: '現金・QR',
      period: '',
    },
  },
};

describe('parseLpPage（読み取り・寛容）', () => {
  it('中身が無ければ null に倒す', () => {
    expect(parseLpPage(null)).toBeNull();
    expect(parseLpPage({})).toBeNull();
    expect(parseLpPage({ catchCopy: '', shop: {} })).toBeNull();
  });

  it('壊れた項目は落とし、https でない画像は外す', () => {
    const lp = parseLpPage({
      catchCopy: ' キャッチ ',
      shop: {
        menuItems: [
          { name: '', price: 100 },
          { name: '品', price: 'x', imageUrl: 'http://example.com/a.jpg' },
          { name: '品2', price: 500, couponPrice: 900 },
        ],
        galleryImages: ['http://example.com/g.jpg', 'https://example.com/g.jpg'],
      },
    });
    expect(lp?.catchCopy).toBe('キャッチ');
    expect(lp?.shop.menuItems).toHaveLength(2);
    expect(lp?.shop.menuItems[0].price).toBeNull();
    expect(lp?.shop.menuItems[0].imageUrl).toBeNull();
    // 元価格より高いクーポン価格は外す
    expect(lp?.shop.menuItems[1].couponPrice).toBeNull();
    expect(lp?.shop.galleryImages).toEqual(['https://example.com/g.jpg']);
  });
});

describe('normalizeLpPageInput（入力・厳密）', () => {
  it('正常な入力を正規化する', () => {
    const lp = normalizeLpPageInput(FULL_LP);
    expect(lp?.catchCopy).toBe('焼きたてを、ステージの合間に');
    expect(lp?.shop.menuItems[0].couponPrice).toBe(600);
    expect(hasShopLpContent(lp)).toBe(true);
  });

  it('null はクリア（null）になる', () => {
    expect(normalizeLpPageInput(null)).toBeNull();
  });

  it('上限超過・不正価格・http 画像はエラーになる', () => {
    expect(() =>
      normalizeLpPageInput({ catchCopy: 'あ'.repeat(81) }),
    ).toThrow();
    expect(() =>
      normalizeLpPageInput({
        shop: { menuItems: [{ name: '品', price: -1 }] },
      }),
    ).toThrow();
    expect(() =>
      normalizeLpPageInput({
        shop: { menuItems: [{ name: '品', price: 500, couponPrice: 600 }] },
      }),
    ).toThrow();
    expect(() =>
      normalizeLpPageInput({
        shop: { galleryImages: ['http://example.com/g.jpg'] },
      }),
    ).toThrow();
    expect(() =>
      normalizeLpPageInput({
        shop: {
          menuItems: Array.from({ length: 13 }, (_, i) => ({ name: `品${i}` })),
        },
      }),
    ).toThrow();
  });

  it('スロットがトップレベルに直接ある書き方も読む', () => {
    const lp = normalizeLpPageInput({
      catchCopy: 'キャッチ',
      menuItems: [{ name: '品', price: 100 }],
    });
    expect(lp?.shop.menuItems).toHaveLength(1);
  });
});

describe('missingLpSlots / resolveLpPatch（必須ゲート）', () => {
  it('必須はキャッチ・メニュー価格・営業時間・出店場所（主写真は含めない）', () => {
    expect(missingLpSlots(null)).toEqual([
      'キャッチコピー',
      'メニュー・価格',
      '営業時間',
      '出店場所',
    ]);
    const lp = normalizeLpPageInput(FULL_LP);
    expect(missingLpSlots(lp)).toEqual([]);
  });

  it("'lp' 化で必須不足なら LpGateError（lpMissing 付き）", () => {
    try {
      resolveLpPatch({ pageStyle: 'lp' }, null);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(LpGateError);
      expect((error as LpGateError).lpMissing).toContain('キャッチコピー');
    }
  });

  it('lpPage と同時に送れば、その内容でゲート判定する', () => {
    const patch = resolveLpPatch(
      { pageStyle: 'lp', lpPage: FULL_LP },
      null,
    );
    expect(patch.pageStyle).toBe('lp');
    expect(patch.lpPage?.catchCopy).toBe('焼きたてを、ステージの合間に');
  });

  it('主写真だけではゲートを通らない（主写真はゲート外だが必須ではない）', () => {
    expect(() =>
      resolveLpPatch(
        { pageStyle: 'lp', imageUrl: 'https://example.com/main.jpg' },
        null,
      ),
    ).toThrow(LpGateError);
  });

  it('LP に触れないボディでは空パッチになる', () => {
    expect(resolveLpPatch({ name: '店' }, null)).toEqual({});
  });

  it('pageStyle の不正値はエラーになる', () => {
    expect(() => resolveLpPatch({ pageStyle: 'fancy' }, null)).toThrow();
  });
});

describe('lpCouponPricePair / shouldRenderShopLp', () => {
  it('元価格とクーポン価格の組を返す', () => {
    const lp = normalizeLpPageInput(FULL_LP);
    expect(lpCouponPricePair(lp!.shop.menuItems)).toEqual({
      price: 800,
      couponPrice: 600,
    });
    expect(lpCouponPricePair([])).toBeNull();
  });

  it('pageStyle lp かスロット入力があれば LP表示', () => {
    const lp = normalizeLpPageInput(FULL_LP);
    expect(shouldRenderShopLp('lp', lp)).toBe(true);
    expect(shouldRenderShopLp('standard', lp)).toBe(true);
    expect(shouldRenderShopLp('lp', null)).toBe(false);
    expect(shouldRenderShopLp('standard', null)).toBe(false);
  });
});
