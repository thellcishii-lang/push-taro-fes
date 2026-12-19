// app/api/events/[eventId]/ai-edit-keys/[keyId]/route.test.ts
// 主催者のAI編集キー失効 API
// - 主催者本人だけが失効できる
// - 対象キーが無ければ404
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  revokeAiEditKey: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  revokeAiEditKey: mocks.revokeAiEditKey,
}));

import { DELETE } from './route';

const EVENT_ID = 'event-1';
const KEY_ID = 'key12345';
const params = {
  params: Promise.resolve({ eventId: EVENT_ID, keyId: KEY_ID }),
};

function request() {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/ai-edit-keys/${KEY_ID}`,
    { method: 'DELETE' },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { id: EVENT_ID, ownerUid: 'owner-1' },
  });
  mocks.revokeAiEditKey.mockResolvedValue(true);
});

describe('DELETE ai-edit-keys/[keyId]', () => {
  it('主催者ガードで弾かれたら失効しない', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
    });
    const res = await DELETE(request(), params);
    expect(res.status).toBe(403);
    expect(mocks.revokeAiEditKey).not.toHaveBeenCalled();
  });

  it('対象キーを失効して ok を返す', async () => {
    const res = await DELETE(request(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mocks.revokeAiEditKey).toHaveBeenCalledWith(EVENT_ID, KEY_ID);
  });

  it('対象キーが無ければ404', async () => {
    mocks.revokeAiEditKey.mockResolvedValue(false);
    const res = await DELETE(request(), params);
    expect(res.status).toBe(404);
  });
});
