// app/api/events/[eventId]/ai-edit-logs/route.test.ts
// 主催者のAI編集履歴 API
// - 主催者本人だけが履歴を見られる
// - 履歴は lib/event-ai-edit.ts の一覧（新しい順）をそのまま返す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  listAiEditLogs: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  listAiEditLogs: mocks.listAiEditLogs,
}));

import { GET } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function log(partial: Record<string, unknown> = {}) {
  return {
    id: 'log-1',
    keyId: 'key12345',
    keyLabel: '自分のAI',
    action: 'update',
    target: 'event-settings',
    summary: 'イベント名を「春の展示会」に変更しました',
    at: '2026-12-31T00:00:00.000Z',
    ...partial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { id: EVENT_ID, ownerUid: 'owner-1' },
  });
  mocks.listAiEditLogs.mockResolvedValue([log()]);
});

describe('GET ai-edit-logs', () => {
  it('主催者ガードで弾かれたら履歴を返さない', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
    expect(mocks.listAiEditLogs).not.toHaveBeenCalled();
  });

  it('対象イベントの履歴一覧を返す', async () => {
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logs).toEqual([log()]);
    expect(mocks.listAiEditLogs).toHaveBeenCalledWith(EVENT_ID);
  });
});
