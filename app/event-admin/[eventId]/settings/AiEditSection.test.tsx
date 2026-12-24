// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// 主催者のAI連携エリア: 発行すると1回限り連携URLと実キー入りの
// 接続メッセージがその場で出て、コピーした方は表示が消え、
// もう一方は残ることを守る
// （2026-12-24: URLだけの形で繋がらない AI 向けに接続メッセージ復活）。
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
    return {
      key: 'pta_key12345.secret-secret-secret',
      connectToken: 'ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
    };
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
  it('発行すると連携URLと接続メッセージが出て、URLをコピーしても接続メッセージは残る', async () => {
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
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは1度だけ開けるリンクで、発行から24時間で期限切れになります。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    expect(container.textContent).toContain(
      '/ai-connect/ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
    );
    expect(container.textContent).toContain('連携URLをコピー');
    // 接続メッセージ（予備）も実キー入りで出る
    expect(container.textContent).toContain(
      '接続メッセージ（URLを開けないAI向け）',
    );
    expect(container.textContent).toContain('接続メッセージをコピー');
    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    expect(textarea!.value).toContain('/ai-edit-guide');
    expect(textarea!.value).toContain('- イベントID: event-1');
    expect(textarea!.value).toContain(
      '- APIのベースURL: http://localhost:3000/api/ai/v1/events/event-1',
    );
    expect(textarea!.value).toContain(
      'X-AI-Key: pta_key12345.secret-secret-secret',
    );
    expect(textarea!.value).toContain('/setup-status');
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
    // コピーしたら連携URLの表示は消えるが、接続メッセージは残る
    expect(container.textContent).not.toContain('/ai-connect/ptl_');
    expect(
      [...container.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('連携URLをコピー'),
      ),
    ).toBe(false);
    expect(container.textContent).toContain('連携URLをコピーしました');
    expect(container.querySelector('textarea')).not.toBeNull();
    // 接続メッセージもコピーでき、コピーしたら表示が消える
    const messageButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('接続メッセージをコピー'),
    );
    expect(messageButton).toBeDefined();
    await act(async () => {
      messageButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(String(writeText.mock.calls[1][0])).toContain(
      'X-AI-Key: pta_key12345.secret-secret-secret',
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.textContent).toContain('接続メッセージをコピーしました');
    await act(async () => root.unmount());
  });
});
