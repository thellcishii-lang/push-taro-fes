// app/api/authenticator/recover/route.test.ts
// 引き継ぎ: 製品単体の連携を先に検証し、無い場合（not_found）だけ
// 共通ポータルの連携で引き継ぐことを検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getVerifiedIdentity: vi.fn(),
  findActiveLinkByUid: vi.fn(),
  verifyRecoveryCode: vi.fn(),
  transferMemberData: vi.fn(),
  retargetLink: vi.fn(),
  verifyPortalRecovery: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/authenticator', () => ({
  getVerifiedIdentity: mocks.getVerifiedIdentity,
  findActiveLinkByUid: mocks.findActiveLinkByUid,
  verifyRecoveryCode: mocks.verifyRecoveryCode,
  transferMemberData: mocks.transferMemberData,
  retargetLink: mocks.retargetLink,
  normalizeRecoveryId: (input: string) =>
    input.toUpperCase().replace(/[\s-]/g, ''),
}));

vi.mock('@/lib/event-coupon', () => ({
  memberIdForDevice: (uid: string) => `member-${uid}`,
}));

vi.mock('@/lib/portal-authenticator-client', () => ({
  verifyPortalRecovery: mocks.verifyPortalRecovery,
}));

const { POST } = await import('./route');

const LOCAL_ID = '8KQ3Z9W4MD';
const PORTAL_ID = '3M7K9QW4ZD';
const IDENTITY = { uid: 'new-uid', memberId: 'new-member' };

function request(recoveryId: string, code = '123456') {
  return new Request('http://localhost/api/authenticator/recover', {
    method: 'POST',
    headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoveryId, code }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getVerifiedIdentity.mockResolvedValue(IDENTITY);
  mocks.findActiveLinkByUid.mockResolvedValue(null);
  mocks.transferMemberData.mockResolvedValue({ transferredEventIds: ['ev-1', 'ev-2'] });
  mocks.retargetLink.mockResolvedValue(undefined);
  mocks.verifyPortalRecovery.mockResolvedValue({ ok: false, reason: 'invalid' });
});

describe('POST /api/authenticator/recover（製品単体の連携）', () => {
  it('製品単体の連携で引き継ぎ、連携ドキュメントも付け替える（ポータルへは問い合わせない）', async () => {
    const link = {
      recoveryId: LOCAL_ID,
      customerUid: 'old-uid',
      status: 'active',
      memberId: 'old-member',
    };
    mocks.verifyRecoveryCode.mockResolvedValue({ result: { ok: true, step: 1 }, link });

    const res = await POST(request(LOCAL_ID));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      alreadyCurrent: false,
      eventCount: 2,
      viaPortal: false,
    });
    expect(mocks.transferMemberData).toHaveBeenCalledWith(
      { uid: 'old-uid', memberId: 'old-member' },
      IDENTITY,
    );
    expect(mocks.retargetLink).toHaveBeenCalledWith(link, IDENTITY);
    expect(mocks.verifyPortalRecovery).not.toHaveBeenCalled();
  });

  it('同じ端末での確認は alreadyCurrent（付け替えなし）', async () => {
    mocks.verifyRecoveryCode.mockResolvedValue({
      result: { ok: true, step: 1 },
      link: { recoveryId: LOCAL_ID, customerUid: 'new-uid', status: 'active', memberId: 'new-member' },
    });
    const res = await POST(request(LOCAL_ID));
    await expect(res.json()).resolves.toEqual({
      alreadyCurrent: true,
      eventCount: 0,
      viaPortal: false,
    });
    expect(mocks.transferMemberData).not.toHaveBeenCalled();
  });

  it('コードが違う（連携ドキュメントあり）場合は汎用エラーで、ポータルへは問い合わせない', async () => {
    mocks.verifyRecoveryCode.mockResolvedValue({
      result: { ok: false, reason: 'invalid' },
      link: { recoveryId: LOCAL_ID, customerUid: 'old-uid', status: 'active', memberId: 'old-member' },
    });
    const res = await POST(request(LOCAL_ID));
    expect(res.status).toBe(400);
    expect(mocks.verifyPortalRecovery).not.toHaveBeenCalled();
    expect(mocks.transferMemberData).not.toHaveBeenCalled();
  });

  it('製品単体がロック中は 429 で、ポータルへは問い合わせない', async () => {
    mocks.verifyRecoveryCode.mockResolvedValue({
      result: { ok: false, reason: 'locked' },
      link: { recoveryId: LOCAL_ID, customerUid: 'old-uid', status: 'active', memberId: 'old-member' },
    });
    const res = await POST(request(LOCAL_ID));
    expect(res.status).toBe(429);
    expect(mocks.verifyPortalRecovery).not.toHaveBeenCalled();
  });

  it('この端末に別の連携が有効なら止める（ポータル経路でも同じ）', async () => {
    mocks.findActiveLinkByUid.mockResolvedValue({
      recoveryId: LOCAL_ID,
      customerUid: 'new-uid',
      status: 'active',
      memberId: 'new-member',
    });
    const res = await POST(request(PORTAL_ID));
    expect(res.status).toBe(400);
    expect(mocks.verifyRecoveryCode).not.toHaveBeenCalled();
    expect(mocks.verifyPortalRecovery).not.toHaveBeenCalled();
  });

  it('形式が不正な復旧IDは汎用エラー', async () => {
    const res = await POST(request('bad'));
    expect(res.status).toBe(400);
    expect(mocks.verifyRecoveryCode).not.toHaveBeenCalled();
  });
});

describe('POST /api/authenticator/recover（共通ポータルの連携）', () => {
  beforeEach(() => {
    mocks.verifyRecoveryCode.mockResolvedValue({
      result: { ok: false, reason: 'not_found' },
      link: null,
    });
  });

  it('製品単体に無い復旧IDはポータルで検証し、旧本人キーのデータを付け替える', async () => {
    mocks.verifyPortalRecovery.mockResolvedValue({
      ok: true,
      identityKey: 'old-member',
      rebound: true,
    });
    const res = await POST(request(PORTAL_ID));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      alreadyCurrent: false,
      eventCount: 2,
      viaPortal: true,
    });
    expect(mocks.verifyPortalRecovery).toHaveBeenCalledWith(PORTAL_ID, '123456', 'new-member');
    expect(mocks.transferMemberData).toHaveBeenCalledWith(
      { uid: '', memberId: 'old-member' },
      IDENTITY,
    );
    // 製品側に連携ドキュメントは無いため付け替え（retarget）はしない
    expect(mocks.retargetLink).not.toHaveBeenCalled();
  });

  it('既にこの端末の本人キーが紐付いていれば alreadyCurrent（viaPortal）', async () => {
    mocks.verifyPortalRecovery.mockResolvedValue({
      ok: true,
      identityKey: 'new-member',
      rebound: false,
    });
    const res = await POST(request(PORTAL_ID));
    await expect(res.json()).resolves.toEqual({
      alreadyCurrent: true,
      eventCount: 0,
      viaPortal: true,
    });
    expect(mocks.transferMemberData).not.toHaveBeenCalled();
  });

  it('この製品への紐付けが無い（identityKey null）は汎用エラー', async () => {
    mocks.verifyPortalRecovery.mockResolvedValue({
      ok: true,
      identityKey: null,
      rebound: true,
    });
    const res = await POST(request(PORTAL_ID));
    expect(res.status).toBe(400);
    expect(mocks.transferMemberData).not.toHaveBeenCalled();
  });

  it('ポータル側がロック中は 429', async () => {
    mocks.verifyPortalRecovery.mockResolvedValue({ ok: false, reason: 'locked' });
    const res = await POST(request(PORTAL_ID));
    expect(res.status).toBe(429);
  });

  it('ポータル検証の失敗・利用不可は汎用エラー（製品単体の挙動は変わらない）', async () => {
    mocks.verifyPortalRecovery.mockResolvedValue({ ok: false, reason: 'invalid' });
    expect((await POST(request(PORTAL_ID))).status).toBe(400);

    mocks.verifyPortalRecovery.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect((await POST(request(PORTAL_ID))).status).toBe(400);
    expect(mocks.transferMemberData).not.toHaveBeenCalled();
  });
});
