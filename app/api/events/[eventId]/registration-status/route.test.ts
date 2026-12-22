// app/api/events/[eventId]/registration-status/route.test.ts
// 登録状態の確認 API: 端末認証トークンから本人を特定し、
// 現在のリセット範囲で登録済みかどうかだけを返すことを検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  getVisitorRegistrationStatus: vi.fn(),
  getMemberAlias: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({
  authAdmin: { verifyIdToken: mocks.verifyIdToken },
}));

vi.mock('@/lib/event-register', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-register')>();
  return {
    ...actual,
    getVisitorRegistrationStatus: mocks.getVisitorRegistrationStatus,
  };
});

vi.mock('@/lib/member-alias', () => ({
  getMemberAlias: mocks.getMemberAlias,
}));

const { GET } = await import('./route');
const { memberIdForDevice } = await import('@/lib/event-coupon');

const UID = 'anon-uid-1';

function request(withAuth = true) {
  return new Request('http://localhost/api/events/event-1/registration-status', {
    headers: withAuth ? { Authorization: 'Bearer id-token' } : {},
  });
}

function params() {
  return { params: Promise.resolve({ eventId: 'event-1' }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyIdToken.mockResolvedValue({ uid: UID });
  mocks.getVisitorRegistrationStatus.mockResolvedValue({
    ok: true,
    registered: true,
    pushEnabled: true,
    channels: ['ch-1'],
  });
  mocks.getMemberAlias.mockResolvedValue(null);
});

describe('GET /api/events/[eventId]/registration-status', () => {
  it('登録済みなら registered=true を返し、端末の識別子から導いた memberId で引く', async () => {
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      registered: true,
      pushEnabled: true,
      channels: ['ch-1'],
      memberId: memberIdForDevice(UID),
    });
    expect(mocks.getVisitorRegistrationStatus).toHaveBeenCalledWith(
      'event-1',
      memberIdForDevice(UID),
    );
  });

  it('未登録なら registered=false を返す', async () => {
    mocks.getVisitorRegistrationStatus.mockResolvedValue({
      ok: true,
      registered: false,
      pushEnabled: false,
      channels: [],
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      registered: false,
      pushEnabled: false,
      channels: [],
      memberId: memberIdForDevice(UID),
    });
  });

  it('別名が付いた端末は別名解決済み memberId を返す（タイル同期と同じキー）', async () => {
    mocks.getMemberAlias.mockResolvedValue('member-alias-resolved');
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.memberId).toBe('member-alias-resolved');
    expect(mocks.getVisitorRegistrationStatus).toHaveBeenCalledWith(
      'event-1',
      'member-alias-resolved',
    );
  });

  it('イベントが無ければ 404', async () => {
    mocks.getVisitorRegistrationStatus.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'イベントが見つかりません',
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(404);
  });

  it('Authorization ヘッダーが無ければ 401 で、状態確認は呼ばない', async () => {
    const res = await GET(request(false), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });

  it('端末の識別子を含まないトークンは 401', async () => {
    mocks.verifyIdToken.mockResolvedValue({ phone_number: '+819012345678' });
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });

  it('トークン検証に失敗したら 401', async () => {
    mocks.verifyIdToken.mockRejectedValue(new Error('expired'));
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
    expect(mocks.getVisitorRegistrationStatus).not.toHaveBeenCalled();
  });
});
