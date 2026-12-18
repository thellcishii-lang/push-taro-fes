// @vitest-environment jsdom
// components/ChatOverlay.test.tsx
// チャット用全画面オーバーレイ: iframe に埋め込みマーカー付き URL を
// 載せ、閉じるボタンで onClose が呼ばれる。開いている間は背面の
// スクロールを止める。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ChatOverlay } from './ChatOverlay';

describe('ChatOverlay', () => {
  it('埋め込みマーカー付きで iframe を開き、閉じるで onClose が呼ばれる', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <ChatOverlay
          locale="ja"
          url="/e/event-1/chat"
          onClose={onClose}
        />,
      );
    });

    const iframe = container.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe('/e/event-1/chat?embed=1');
    expect(document.body.style.overflow).toBe('hidden');

    const closeButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('閉じる'),
    );
    expect(closeButton).toBeDefined();
    await act(async () => {
      closeButton?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    expect(document.body.style.overflow).toBe('');
    container.remove();
  });

  it('見出しを渡すとタイトルに使う', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ChatOverlay
          locale="ja"
          url="/e/event-1/exhibitor/chat"
          title="出店者チャット"
          onClose={() => {}}
        />,
      );
    });
    expect(container.textContent).toContain('出店者チャット');
    const iframe = container.querySelector('iframe');
    expect(iframe?.getAttribute('title')).toBe('出店者チャット');
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
