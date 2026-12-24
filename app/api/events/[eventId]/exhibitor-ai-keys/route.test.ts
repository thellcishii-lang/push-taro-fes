// app/api/events/[eventId]/exhibitor-ai-keys/route.test.ts
// 自分専用AIキーの発行・一覧・失効（出店者セッション用）:
// - 出店者本人だけが自分のキーを扱える（ガードの結果をそのまま返す）
// - 発行時は平文キーは返さず、1回限り連携トークンだけ返す
// - 他社のキーの失効は lib が false を返し 404 になる
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventExhibitor: vi.fn(),
  issueExhibitorAiKey: vi.fn(),
  listExhibitorAiKeys: vi.fn(),
  revokeExhibitorAiKey: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventExhibitor: mocks.requireEventExhibitor,
}));
vi.mock('@/lib/exhibitor-ai-key', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/exhibitor-ai-key')>();
  return {
    ...actual,
    issueExhibitorAiKey: mocks.issueExhibitorAiKey,
    listExhibitorAiKeys: mocks.listExhibitorAiKeys,
    revokeExhibitorAiKey: mocks.revokeExhibitorAiKey,
  };
});

import { GET, POST } from './route';
import { DELETE } from './[keyId]/route';

const exhibitor = {
  id: 'exhibitor-1',
  name: '株式会社アルファ',
  email: 'a@example.com',
  hasAccessCode: true,
  lang: 'ja' as const,
  billingSuspended: false,
  chatComment: '',
  chatIconUrl: null,
  chatActive: false,
};

const params = { params: Promise.resolve({ eventId: 'event-1' }) };
const keyParams = {
  params: Promise.resolve({ eventId: 'event-1', keyId: 'key12345' }),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventExhibitor.mockResolvedValue({
    exhibitor: { ...exhibitor },
    event: { id: 'event-1', name: 'テスト展示会' },
  });
  mocks.listExhibitorAiKeys.mockResolvedValue([]);
  mocks.issueExhibitorAiKey.mockResolvedValue({
    key: 'pte_event-1.key12345.secret-secret-secret',
    connectToken: 'ptl_e.event-1.key12345.token12345.secret-secret-secret-secret',
    connectTokenExpiresAt: '2027-01-01T00:00:00.000Z',
    summary: { id: 'key12345', label: '', createdAt: '', lastUsedAt: null, revokedAt: null, revoked: false },
  });
  mocks.revokeExhibitorAiKey.mockResolvedValue(true);
});

describe('GET /api/events/[eventId]/exhibitor-ai-keys', () => {
  it('自分のキー一覧を返す', async () => {
    const res = await GET(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys'),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.listExhibitorAiKeys).toHaveBeenCalledWith('event-1', 'exhibitor-1');
  });

  it('出店者でなければガードのエラーを返す', async () => {
    mocks.requireEventExhibitor.mockResolvedValue({
      error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
    });
    const res = await GET(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys'),
      params,
    );
    expect(res.status).toBe(403);
    expect(mocks.listExhibitorAiKeys).not.toHaveBeenCalled();
  });
});

describe('POST /api/events/[eventId]/exhibitor-ai-keys', () => {
  it('キーを発行し、連携トークンと平文キー（発行直後の1回だけ）を返す', async () => {
    const res = await POST(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: '自分のClaude' }),
      }),
      params,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe('pte_event-1.key12345.secret-secret-secret');
    expect(body.connectToken).toBe('ptl_e.event-1.key12345.token12345.secret-secret-secret-secret');
    expect(body.connectTokenExpiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(mocks.issueExhibitorAiKey).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      '自分のClaude',
    );
  });

  it('長すぎるラベルは 400', async () => {
    const res = await POST(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'あ'.repeat(41) }),
      }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.issueExhibitorAiKey).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/events/[eventId]/exhibitor-ai-keys/[keyId]', () => {
  it('自分のキーを失効する', async () => {
    const res = await DELETE(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys/key12345', {
        method: 'DELETE',
      }),
      keyParams,
    );
    expect(res.status).toBe(200);
    expect(mocks.revokeExhibitorAiKey).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      'key12345',
    );
  });

  it('他社のキー・不存在は 404', async () => {
    mocks.revokeExhibitorAiKey.mockResolvedValue(false);
    const res = await DELETE(
      new Request('http://localhost/api/events/event-1/exhibitor-ai-keys/key12345', {
        method: 'DELETE',
      }),
      keyParams,
    );
    expect(res.status).toBe(404);
  });
});
