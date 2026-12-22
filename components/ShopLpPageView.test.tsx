// @vitest-environment jsdom
// components/ShopLpPageView.test.tsx
// LP風ページの描画確認: スロットが表示され、空の任意セクションは
// 見出しごと出ないこと、価格表示（元価格→クーポン価格）を固定する。
import { describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ShopLpPageView } from './ShopLpPageView';
import { normalizeLpPageInput } from '@/lib/event-lp-page';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function renderView(lpInput: unknown, imageUrl: string | null = null) {
  const lpPage = normalizeLpPageInput(lpInput);
  if (!lpPage) throw new Error('lpPage が空です');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ShopLpPageView
        shopName="テスト屋台"
        imageUrl={imageUrl}
        lpPage={lpPage}
        locale="ja"
      />,
    );
  });
  return { container, root };
}

describe('ShopLpPageView', () => {
  it('キャッチ・こだわり・お品書き・出店情報が表示される', async () => {
    const { container, root } = await renderView(
      {
        catchCopy: '焼きたてを、ステージの合間に',
        shop: {
          sellingPoints: [{ title: '炭火焼き', text: '注文を受けてから焼きます' }],
          menuItems: [
            {
              name: '焼きそば',
              description: '特製ソース',
              price: 800,
              couponPrice: 600,
              badge: '人気No.1',
            },
          ],
          shopInfo: { hours: '10:00-20:00', location: 'フードエリア A-3' },
        },
      },
      'https://example.com/main.jpg',
    );
    const text = container.textContent ?? '';
    expect(text).toContain('焼きたてを、ステージの合間に');
    expect(text).toContain('テスト屋台');
    expect(text).toContain('こだわり');
    expect(text).toContain('炭火焼き');
    expect(text).toContain('お品書き');
    expect(text).toContain('焼きそば');
    expect(text).toContain('人気No.1');
    expect(text).toContain('¥800');
    expect(text).toContain('¥600');
    expect(text).toContain('クーポン価格');
    expect(text).toContain('出店情報');
    expect(text).toContain('フードエリア A-3');
    // 主写真が出る
    expect(
      container.querySelector('img[src="https://example.com/main.jpg"]'),
    ).toBeTruthy();
    await act(async () => root.unmount());
  });

  it('空の任意セクションは見出しごと出ない', async () => {
    const { container, root } = await renderView({
      catchCopy: 'キャッチだけ',
      shop: {
        menuItems: [{ name: '品', price: 100 }],
        shopInfo: { hours: '10:00-20:00', location: '場所' },
      },
    });
    const text = container.textContent ?? '';
    expect(text).not.toContain('こだわり');
    expect(text).not.toContain('店主のストーリー');
    expect(text).not.toContain('ギャラリー');
    // 主写真が無くても描画は成立する
    expect(text).toContain('キャッチだけ');
    expect(text).toContain('お品書き');
    await act(async () => root.unmount());
  });
});
