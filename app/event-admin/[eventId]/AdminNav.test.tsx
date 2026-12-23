// @vitest-environment jsdom
// 管理画面ナビ（AdminNav）の出し分けテスト（初詣 AdminNav.test.tsx の移植）。
// 主催者トップ（イベント設定）の左メニューでは、イベント設定の直下に
// AI連携の導線を出す（AI連携はイベント単位: 1つなら直行、複数なら
// イベント名付きで1行ずつ）。
// イベント内メニューは AI連携が番号なしでダッシュボードの直下に1つだけ、
// ⑤設定 → ⑥チャット の順（⑥⑤の逆順だったのを直した）。
import { describe, it, afterEach, expect } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AdminNav } from './AdminNav';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function renderNav(el: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(el);
  });
  return container;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

function links(c: HTMLDivElement): Array<{ href: string; text: string }> {
  return Array.from(c.querySelectorAll('a')).map((a) => ({
    href: a.getAttribute('href') ?? '',
    text: (a.textContent ?? '').trim(),
  }));
}

describe('AdminNav（主催者トップ）', () => {
  it('イベントが無い場合はイベント設定のみで、AI連携の行は出ない', () => {
    const c = renderNav(<AdminNav current="設定" locale="ja" aiEvents={[]} />);
    expect(c.textContent).toContain('イベント設定');
    expect(c.textContent).not.toContain('AI連携');
    expect(links(c).filter((l) => l.href.endsWith('/ai'))).toHaveLength(0);
  });

  it('イベントが1つなら、イベント設定の直下に「AI連携」がそのイベントのAI連携へ直行する', () => {
    const c = renderNav(
      <AdminNav current="設定" locale="ja" aiEvents={[{ id: 'ev1', name: '森里フェス' }]} />,
    );
    const ai = links(c).filter((l) => l.href === '/event-admin/ev1/ai');
    expect(ai).toHaveLength(1);
    expect(ai[0].text).toBe('AI連携');
    const rows = Array.from(c.querySelectorAll('nav > *')).map((n) =>
      (n.textContent ?? '').trim(),
    );
    expect(rows[0]).toBe('イベント設定');
    expect(rows[1]).toBe('AI連携');
  });

  it('イベントが複数なら、イベント名付きで1行ずつ並ぶ', () => {
    const c = renderNav(
      <AdminNav
        current="設定"
        locale="ja"
        aiEvents={[
          { id: 'evA', name: '森里フェス' },
          { id: 'evB', name: '川辺フェス' },
        ]}
      />,
    );
    const ai = links(c).filter((l) => l.href.endsWith('/ai'));
    expect(ai).toEqual([
      { href: '/event-admin/evA/ai', text: 'AI連携（森里フェス）' },
      { href: '/event-admin/evB/ai', text: 'AI連携（川辺フェス）' },
    ]);
  });
});

describe('AdminNav（イベント内）', () => {
  it('AI連携は番号なしでダッシュボードの直下に1つだけ出て、トップ用の行は混ざらない', () => {
    const c = renderNav(
      <AdminNav eventId="ev1" eventName="森里フェス" current="ダッシュボード" locale="ja" />,
    );
    const ai = links(c).filter((l) => l.href === '/event-admin/ev1/ai');
    expect(ai).toHaveLength(1);
    expect(ai[0].text).toBe('AI連携');
    expect(links(c).filter((l) => l.text === 'イベント設定')).toHaveLength(0);
  });

  it('メニューの並びはダッシュボード→AI連携→①〜⑥で、⑤設定が⑥チャットより先', () => {
    const c = renderNav(
      <AdminNav eventId="ev1" eventName="森里フェス" current="ダッシュボード" locale="ja" />,
    );
    const rows = Array.from(c.querySelectorAll('nav > *')).map((n) =>
      (n.textContent ?? '').trim(),
    );
    // 先頭2行は「← イベント一覧」の戻りリンクとイベント名見出し。
    expect(rows.slice(2)).toEqual([
      'ダッシュボード',
      'AI連携',
      '① タイムテーブル',
      '② プッシュ＋消込',
      '③ 予約配信',
      '④ クーポン管理',
      '⑤ 設定',
      '⑥ チャット',
    ]);
  });
});
