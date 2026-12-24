// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// 主催者のAI連携エリア: 発行すると連携URLだけがその場で
// 出て、コピーしたら表示が消えることを守る
// （2026-12-24: 接続メッセージの予備表示は廃止）。
import { describe, it, vi, beforeEach, expect } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { AiEditSection } from './AiEditSection';

const calls: Array<{ path: string; method: string }> = [];

async function callApi(
  path: string,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  const method = init?.method ?? 'GET';
  calls.push({ path, method });
  if (path.endsWith('/ai-edit-keys') && method === 'GET') return { keys: [] };
  if (path.endsWith('/ai-edit-logs')) return { logs: [] };
  if (path.endsWith('/ai-edit-keys') && method === 'POST') {
    return { connectToken: 'ptl_a.event-1.key12345.token12345.secret-secret-secret-secret' };
  }
  throw new Error(`unexpected call: ${method} ${path}`);
}

async function renderSection(): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <AiEditSection eventId="event-1" locale="ja" callApi={callApi} />,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { container, root };
}

beforeEach(() => {
  calls.length = 0;
  document.body.innerHTML = '';
});

describe('AiEditSection', () => {
  it('発行すると連携URLと大きなコピーボタンだけが出て、コピーしたら消える', async () => {
    const { container, root } = await renderSection();
    const issueButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('AI連携URLを発行する'),
    );
    expect(issueButton).toBeDefined();
    await act(async () => {
      issueButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.textContent).toContain(
      'AI連携URL（このURLをAIに渡すだけ）',
    );
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは、最初に開いてから30分以内なら何度でも開けます。発行から24時間以内に開いて下さい。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    expect(container.textContent).toContain(
      '/ai-connect/ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
    );
    expect(container.textContent).toContain('連携URLをコピー');
    // 接続メッセージの予備表示（見出し・本文・コピーボタン）は出ない
    expect(container.textContent).not.toContain('接続メッセージ');
    expect(container.textContent).not.toContain('文章をすべてコピー');
    expect(container.textContent).not.toContain('X-AI-Key:');
    expect(container.textContent).not.toContain('pta_');
    expect(container.querySelector('pre')).toBeNull();
    // 連携URLのコピーは残り、コピーしたら表示が消える
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const copyButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('連携URLをコピー'),
    );
    expect(copyButton).toBeDefined();
    await act(async () => {
      copyButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0][0])).toContain(
      '/ai-connect/ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // コピーしたら連携URLの表示は消える
    expect(container.textContent).not.toContain('/ai-connect/ptl_');
    expect(
      [...container.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('連携URLをコピー'),
      ),
    ).toBe(false);
    expect(container.textContent).toContain('連携URLをコピーしました');
    await act(async () => root.unmount());
  });
});
