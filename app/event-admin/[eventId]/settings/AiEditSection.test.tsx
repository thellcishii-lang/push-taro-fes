// @vitest-environment jsdom
// app/event-admin/[eventId]/settings/AiEditSection.test.tsx
// 主催者のAI編集キー発行エリア: 発行すると接続URL（主）と
// 接続メッセージ（予備）がその場で1回だけ出ることを守る。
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
    return { key: 'pta_key12345.secret-secret-secret' };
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
  it('発行すると接続URLと大きなコピーボタン、予備の接続メッセージが出る', async () => {
    const { container, root } = await renderSection();
    const issueButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('キーを発行する'),
    );
    expect(issueButton).toBeDefined();
    await act(async () => {
      issueButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.textContent).toContain(
      'AI接続URL（このURLをAIに渡すだけ）',
    );
    expect(container.textContent).toContain(
      '/ai-connect/pta_key12345.secret-secret-secret',
    );
    expect(container.textContent).toContain('接続URLをコピー');
    // 予備の接続メッセージも残る
    expect(container.textContent).toContain(
      '接続メッセージ（予備：URLを開けないAI向け）',
    );
    expect(container.textContent).toContain(
      'X-AI-Key: pta_key12345.secret-secret-secret',
    );
    await act(async () => root.unmount());
  });
});
