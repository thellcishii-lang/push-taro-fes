// lib/event-member-auth.test.ts
// 端末認証のみの本人キー導出と、端末会員の memberId がクーポンの
// 各キーにそのまま流れること（取得・消込の作法で扱えること）を検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

// memberIdFromRequest の別名解決用フェイク（認証 + 別名ストア）
const fake = vi.hoisted(() => {
  const aliases = new Map<string, Record<string, any>>();
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => ({
          exists: aliases.has(`${name}/${id}`),
          data: () => aliases.get(`${name}/${id}`),
        }),
      }),
    }),
  };
  const authAdmin = {
    verifyIdToken: async (token: string) => {
      if (token !== 'good-token') throw new Error('invalid');
      return { uid: 'anon-uid-xyz' };
    },
  };
  return { aliases, db, authAdmin };
});

vi.mock('@/lib/firebase-admin', () => ({
  db: fake.db,
  authAdmin: fake.authAdmin,
  messaging: {},
}));

import {
  baseMemberIdFromRequest,
  memberIdFromRequest,
  resolveMemberIdFromClaims,
} from './event-member-auth';
import { claimIdFor, memberIdForDevice } from './event-coupon';

const DEVICE_UID = 'anon-uid-xyz';

describe('resolveMemberIdFromClaims（端末認証のみ）', () => {
  it('uid から端末の memberId を導く', () => {
    expect(resolveMemberIdFromClaims({ uid: DEVICE_UID })).toBe(
      memberIdForDevice(DEVICE_UID),
    );
  });

  it('電話番号がクレームにあっても端末キーで導く（電話はキーにしない）', () => {
    expect(
      resolveMemberIdFromClaims({ uid: DEVICE_UID, phone_number: '+819012345678' } as never),
    ).toBe(memberIdForDevice(DEVICE_UID));
  });

  it('uid の無いトークンは本人として扱わない', () => {
    expect(resolveMemberIdFromClaims({})).toBeNull();
    expect(resolveMemberIdFromClaims({ uid: '' })).toBeNull();
    expect(resolveMemberIdFromClaims({ uid: 123 })).toBeNull();
  });

  it('memberId は決定的で uid そのものを含まない', () => {
    expect(memberIdForDevice(DEVICE_UID)).toBe(memberIdForDevice(DEVICE_UID));
    expect(memberIdForDevice(DEVICE_UID)).not.toContain(DEVICE_UID);
    expect(memberIdForDevice(DEVICE_UID)).not.toBe(memberIdForDevice('another-uid'));
  });
});

describe('memberIdFromRequest（別名解決）', () => {
  const request = () =>
    new Request('https://example.com/api/events/e1/registration-status', {
      headers: { Authorization: 'Bearer good-token' },
    });

  beforeEach(() => {
    fake.aliases.clear();
  });

  it('別名が無ければ端末キーそのまま', async () => {
    await expect(memberIdFromRequest(request())).resolves.toEqual({
      memberId: memberIdForDevice(DEVICE_UID),
    });
  });

  it('別名が付いた端末は本人の memberId になる', async () => {
    fake.aliases.set(`memberUidAliases/${memberIdForDevice(DEVICE_UID)}`, {
      memberId: 'member-real',
    });
    await expect(memberIdFromRequest(request())).resolves.toEqual({
      memberId: 'member-real',
    });
    // 別名付け前の端末キーは base 側で引ける
    await expect(baseMemberIdFromRequest(request())).resolves.toEqual({
      memberId: memberIdForDevice(DEVICE_UID),
    });
  });

  it('トークンが不正なら 401 エラー', async () => {
    const bad = new Request('https://example.com/api', {
      headers: { Authorization: 'Bearer bad-token' },
    });
    const result = await memberIdFromRequest(bad);
    expect('error' in result).toBe(true);
  });
});

describe('端末会員の memberId の流れ（クーポン）', () => {
  const deviceMemberId = memberIdForDevice(DEVICE_UID);

  it('取得記録のキーが端末会員でも組み立てられる', () => {
    expect(claimIdFor(deviceMemberId, 'coupon-1')).toBe(`${deviceMemberId}_coupon-1`);
  });
});
