// app/api/events/[eventId]/notifications/off/route.test.ts
// 通知オフ API の検証: 認証必須、オフで pushEnabled: false が返ること。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  memberIdFromRequest: vi.fn(),
  disableEventPush: vi.fn(),
}));

vi.mock('@/lib/event-member-auth', () => ({
  memberIdFromRequest: mocks.memberIdFromRequest,
}));

vi.mock('@/lib/event-register', () => ({
  disableEventPush: mocks.disableEventPush,
}));

const { POST } = await import('./route');

const EVENT_ID = 'event-1';

function request() {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/notifications/off`,
    { method: 'POST' },
  );
}

function params(eventId: string = EVENT_ID) {
  return { params: Promise.resolve({ eventId }) };
}

beforeEach(() => {
  mocks.memberIdFromRequest.mockReset();
  mocks.memberIdFromRequest.mockResolvedValue({ memberId: 'member-1' });
  mocks.disableEventPush.mockReset();
  mocks.disableEventPush.mockResolvedValue({ ok: true });
});

describe('通知オフ API', () => {
  it('認証が無ければ 401 で、オフ処理は呼ばない', async () => {
    mocks.memberIdFromRequest.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await POST(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.disableEventPush).not.toHaveBeenCalled();
  });

  it('オフにすると pushEnabled: false が返る', async () => {
    const res = await POST(request(), params());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      pushEnabled: false,
    });
    expect(mocks.disableEventPush).toHaveBeenCalledWith(EVENT_ID, 'member-1');
  });

  it('イベントが無ければ 404', async () => {
    mocks.disableEventPush.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'イベントが見つかりません',
    });
    const res = await POST(request(), params());
    expect(res.status).toBe(404);
  });
});
