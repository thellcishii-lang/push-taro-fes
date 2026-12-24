// @vitest-environment jsdom
// components/ExhibitorAiKeySection.test.tsx
// 自分専用AIキーの発行エリア: 発行すると連携URLだけが
// その場で出てコピーしたら消えること（接続メッセージの予備表示は廃止）、
// キー一覧に反映されること、
// 失効ボタンで失効APIが呼ばれることを守る。
import { describe, it, vi, beforeEach, expect } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import ExhibitorAiKeySection from './ExhibitorAiKeySection';

interface KeyItem {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

let keys: KeyItem[] = [];
const calls: Array<{ path: string; method: string }> = [];

async function callApi(path: string, init?: RequestInit): Promise<unknown> {
  const method = init?.method ?? 'GET';
  calls.push({ path, method });
  if (path.endsWith('/exhibitor-ai-keys') && method === 'GET') {
    return { keys };
  }
  if (path.endsWith('/exhibitor-ai-keys') && method === 'POST') {
    const body = JSON.parse(String(init?.body ?? '{}')) as { label?: string };
    keys = [
      {
        id: 'key12345',
        label: body.label ?? '',
        createdAt: '2026-12-13T10:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
        revoked: false,
      },
      ...keys,
    ];
    return { keyId: 'key12345', connectToken: 'ptl_e.event-1.key12345.token12345.secret-secret-secret-secret' };
  }
  if (method === 'DELETE') {
    keys = keys.map((k) =>
      path.endsWith(k.id) ? { ...k, revoked: true, revokedAt: '2026-12-13T11:00:00.000Z' } : k,
    );
    return { ok: true };
  }
  throw new Error(`unexpected call: ${method} ${path}`);
}

async function renderSection(): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ExhibitorAiKeySection eventId="event-1" locale="ja" callApi={callApi} />,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { container, root };
}

beforeEach(() => {
  keys = [];
  calls.length = 0;
  document.body.innerHTML = '';
});

describe('ExhibitorAiKeySection', () => {
  it('キー未発行の案内と発行ボタンが出る', async () => {
    const { container, root } = await renderSection();
    expect(container.textContent).toContain('発行済みのキーはありません');
    expect(container.textContent).toContain('AI連携URLを発行する');
    await act(async () => root.unmount());
  });

  it('発行すると連携URLだけが出てコピーしたら消え、一覧に有効なキーが並ぶ', async () => {
    const { container, root } = await renderSection();
    const issueButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'AI連携URLを発行する',
    );
    expect(issueButton).toBeDefined();
    await act(async () => {
      issueButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    // 連携URLだけが出て、大きなコピーボタンが付く
    expect(container.textContent).toContain('AI連携URL（このURLをAIに渡すだけ）');
    expect(container.textContent).toContain('連携するAIにこのURLをコピーして渡して下さい。連携用URLは、最初に開いてから30分以内なら何度でも開けます。発行から24時間以内に開いて下さい。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。');
    expect(container.textContent).toContain(
      '/ai-connect/ptl_e.event-1.key12345.token12345.secret-secret-secret-secret',
    );
    expect(container.textContent).toContain('連携URLをコピー');
    // 接続メッセージの予備表示（見出し・本文・コピーボタン）は出ない
    expect(container.textContent).not.toContain('接続メッセージ');
    expect(container.textContent).not.toContain('文章をすべてコピー');
    expect(container.textContent).not.toContain('X-AI-Key:');
    expect(container.textContent).not.toContain('pte_');
    expect(container.querySelector('textarea')).toBeNull();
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
      '/ai-connect/ptl_e.event-1.key12345.token12345.secret-secret-secret-secret',
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.textContent).not.toContain('/ai-connect/ptl_');
    expect(
      [...container.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('連携URLをコピー'),
      ),
    ).toBe(false);
    expect(container.textContent).toContain('連携URLをコピーしました');
    expect(container.textContent).toContain('有効');
    expect(container.textContent).toContain('失効する');
    await act(async () => root.unmount());
  });

  it('失効ボタンで失効APIが呼ばれ、失効済み表示になる', async () => {
    keys = [
      {
        id: 'key12345',
        label: '自分のClaude',
        createdAt: '2026-12-13T10:00:00.000Z',
        lastUsedAt: null,
        revokedAt: null,
        revoked: false,
      },
    ];
    const { container, root } = await renderSection();
    const revokeButton = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '失効する',
    );
    expect(revokeButton).toBeDefined();
    await act(async () => {
      revokeButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls).toContainEqual({
      path: '/api/events/event-1/exhibitor-ai-keys/key12345',
      method: 'DELETE',
    });
    expect(container.textContent).toContain('失効済み');
    await act(async () => root.unmount());
  });
});
