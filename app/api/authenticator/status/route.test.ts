// app/api/authenticator/status/route.test.ts
// 連携状態: 製品単体の連携に加えて、共通ポータルの連携対象かどうか
// （portalCovered / portalRecoveryId）を返すことを検証する。
// ポータルへの問い合わせが失敗しても製品単体の表示は止めない（fail-soft）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getVerifiedIdentity: vi.fn(),
  findActiveLinkByUid: vi.fn(),
  fetchPortalCoverage: vi.fn(),
  getMemberAlias: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  enforceRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/authenticator', () => ({
  getVerifiedIdentity: mocks.getVerifiedIdentity,
  findActiveLinkByUid: mocks.findActiveLinkByUid,
  formatRecoveryId: (id: string) => id,
}));

vi.mock('@/lib/portal-authenticator-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/portal-authenticator-client')>();
  return { ...actual, fetchPortalCoverage: mocks.fetchPortalCoverage };
});

vi.mock('@/lib/member-alias', () => ({
  getMemberAlias: mocks.getMemberAlias,
}));

const { POST } = await import('./route');

function request() {
  return new Request('http://localhost/api/authenticator/status', {
    method: 'POST',
    headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
    body: '{}',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getVerifiedIdentity.mockResolvedValue({ uid: 'uid-1', memberId: 'member-1' });
  mocks.findActiveLinkByUid.mockResolvedValue(null);
  mocks.fetchPortalCoverage.mockResolvedValue(null);
  mocks.getMemberAlias.mockResolvedValue(null);
});

describe('POST /api/authenticator/status', () => {
  it('未認証は 401', async () => {
    mocks.getVerifiedIdentity.mockResolvedValue(null);
    const res = await POST(request());
    expect(res.status).toBe(401);
  });

  it('どちらも無ければ linked=false / portalCovered=false', async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      linked: false,
      recoveryId: null,
      portalCovered: false,
      portalRecoveryId: null,
      memberId: 'member-1',
    });
  });

  it('ポータル連携の対象なら portalCovered=true とポータルの復旧IDを返す', async () => {
    mocks.fetchPortalCoverage.mockResolvedValue({
      portalLinked: true,
      authenticatorLinked: true,
      recoveryId: '8KQ3Z-9W4MD',
    });
    const res = await POST(request());
    await expect(res.json()).resolves.toEqual({
      linked: false,
      recoveryId: null,
      portalCovered: true,
      portalRecoveryId: '8KQ3Z-9W4MD',
      memberId: 'member-1',
    });
    expect(mocks.fetchPortalCoverage).toHaveBeenCalledWith('member-1');
  });

  it('ポータルへ紐付いていても連携が無ければ portalCovered=false', async () => {
    mocks.fetchPortalCoverage.mockResolvedValue({
      portalLinked: true,
      authenticatorLinked: false,
      recoveryId: null,
    });
    const res = await POST(request());
    const data = await res.json();
    expect(data.portalCovered).toBe(false);
    expect(data.portalRecoveryId).toBeNull();
  });

  it('製品単体の連携とポータル連携の両方を返す', async () => {
    mocks.findActiveLinkByUid.mockResolvedValue({
      recoveryId: 'LOCAL12345',
      customerUid: 'uid-1',
      status: 'active',
      memberId: 'member-1',
    });
    mocks.fetchPortalCoverage.mockResolvedValue({
      portalLinked: true,
      authenticatorLinked: true,
      recoveryId: '8KQ3Z-9W4MD',
    });
    const res = await POST(request());
    await expect(res.json()).resolves.toEqual({
      linked: true,
      recoveryId: 'LOCAL12345',
      portalCovered: true,
      portalRecoveryId: '8KQ3Z-9W4MD',
      memberId: 'member-1',
    });
  });

  it('別名が付いた端末は別名解決済み memberId でポータル判定し、それを返す', async () => {
    mocks.getMemberAlias.mockResolvedValue('member-alias-resolved');
    const res = await POST(request());
    const data = await res.json();
    expect(mocks.getMemberAlias).toHaveBeenCalledWith('member-1');
    expect(mocks.fetchPortalCoverage).toHaveBeenCalledWith(
      'member-alias-resolved',
    );
    expect(data.memberId).toBe('member-alias-resolved');
  });

  it('別名の確認に失敗したら端末キーそのままで進める', async () => {
    mocks.getMemberAlias.mockRejectedValue(new Error('firestore down'));
    const res = await POST(request());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.memberId).toBe('member-1');
    expect(mocks.fetchPortalCoverage).toHaveBeenCalledWith('member-1');
  });

  it('ポータル問い合わせ失敗（null）でも製品単体の連携表示は止めない', async () => {
    mocks.findActiveLinkByUid.mockResolvedValue({
      recoveryId: 'LOCAL12345',
      customerUid: 'uid-1',
      status: 'active',
      memberId: 'member-1',
    });
    mocks.fetchPortalCoverage.mockResolvedValue(null);
    const res = await POST(request());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.linked).toBe(true);
    expect(data.portalCovered).toBe(false);
    expect(data.portalRecoveryId).toBeNull();
  });
});
