// app/api/events/[eventId]/ai-edit-keys/route.test.ts
// 主催者のAI編集キー発行・一覧 API
// - 主催者本人ガードを通らない場合は発行・一覧とも止まる
// - 発行レスポンスでは平文キーは返さず、1回限り連携トークンだけ返す
// - 一覧ではメタ情報だけ返す
// - ラベル検証は lib/event-ai-edit.ts の規則を通す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  issueAiEditKey: vi.fn(),
  listAiEditKeys: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('@/lib/event-ai-edit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-ai-edit')>();
  return {
    ...actual,
    issueAiEditKey: mocks.issueAiEditKey,
    listAiEditKeys: mocks.listAiEditKeys,
  };
});

import { GET, POST } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function summary(partial: Record<string, unknown> = {}) {
  return {
    id: 'key12345',
    label: '自分のAI',
    createdAt: '2026-12-31T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    revoked: false,
    ...partial,
  };
}

function postRequest(body?: unknown) {
  return new Request(`http://localhost/api/events/${EVENT_ID}/ai-edit-keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { id: EVENT_ID, ownerUid: 'owner-1' },
  });
  mocks.issueAiEditKey.mockResolvedValue({
    key: 'pta_key12345.secret-secret-secret',
    connectToken: 'ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
    connectTokenExpiresAt: '2027-01-01T00:00:00.000Z',
    summary: summary(),
  });
  mocks.listAiEditKeys.mockResolvedValue([summary()]);
});

describe('POST ai-edit-keys', () => {
  it('主催者ガードで弾かれたら発行しない', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
    });
    const res = await POST(postRequest({ label: '自分のAI' }), params);
    expect(res.status).toBe(403);
    expect(mocks.issueAiEditKey).not.toHaveBeenCalled();
  });

  it('ラベルを整えて発行し、連携トークンと平文キー（発行直後の1回だけ）を201で返す', async () => {
    const res = await POST(postRequest({ label: '  自分のAI  ' }), params);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.key).toBe('pta_key12345.secret-secret-secret');
    expect(body.connectToken).toBe('ptl_a.event-1.key12345.token12345.secret-secret-secret-secret');
    expect(body.connectTokenExpiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(body.summary).toEqual(summary());
    expect(mocks.issueAiEditKey).toHaveBeenCalledWith(EVENT_ID, '自分のAI');
  });

  it('本文が無くてもラベルなしで発行できる', async () => {
    mocks.issueAiEditKey.mockResolvedValue({
      key: 'pta_key12345.secret-secret-secret',
      connectToken: 'ptl_a.event-1.key12345.token12345.secret-secret-secret-secret',
      connectTokenExpiresAt: '2027-01-01T00:00:00.000Z',
      summary: summary({ label: '' }),
    });
    const res = await POST(postRequest(), params);
    expect(res.status).toBe(201);
    expect(mocks.issueAiEditKey).toHaveBeenCalledWith(EVENT_ID, '');
  });

  it('長すぎるラベルは400で発行しない', async () => {
    const res = await POST(postRequest({ label: 'あ'.repeat(41) }), params);
    expect(res.status).toBe(400);
    expect(mocks.issueAiEditKey).not.toHaveBeenCalled();
  });
});

describe('GET ai-edit-keys', () => {
  it('主催者ガードで弾かれたら一覧を返さない', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
    expect(mocks.listAiEditKeys).not.toHaveBeenCalled();
  });

  it('メタ情報だけを返し、平文やハッシュを含めない', async () => {
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.keys).toEqual([summary()]);
    expect(body.keys[0]).not.toHaveProperty('key');
    expect(body.keys[0]).not.toHaveProperty('hash');
    expect(JSON.stringify(body)).not.toContain('secret-secret-secret');
  });
});
