// lib/portal-authenticator-client.test.ts
// 共通ポータルの Authenticator 連携クライアント（応答の解釈と fail-soft）を検証する。
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  PORTAL_AUTHENTICATOR_PRODUCT,
  PORTAL_COVERAGE_API_URL,
  PORTAL_VERIFY_RECOVERY_API_URL,
  buildPortalCoverageBody,
  buildPortalRecoveryBody,
  fetchPortalCoverage,
  isPortalCovered,
  parsePortalCoverageResponse,
  parsePortalRecoveryResponse,
  verifyPortalRecovery,
} from './portal-authenticator-client';
vi.mock('./firebase-admin', () => ({
  db: {},
  authAdmin: {},
  messaging: {},
}));

import { UNIFIED_PORTAL_PRODUCT } from './portal-link-shared';

// 本人キー（memberId）は端末 uid の SHA-256 ハッシュ。生の uid ではない。
const DEVICE_UID = 'device-uid-1';
const MEMBER_ID = createHash('sha256').update(`device:${DEVICE_UID}`).digest('hex');
const NEW_MEMBER_ID = createHash('sha256').update('device:device-uid-2').digest('hex');
const PHONE = '+819012345678';
const sec = 'portal-test-value';

function fakeFetch(status: number, data: unknown) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  }));
}

describe('product / body builders', () => {
  it('製品 ID は portal-link-shared の UNIFIED_PORTAL_PRODUCT と同じ fes', () => {
    expect(PORTAL_AUTHENTICATOR_PRODUCT).toBe(UNIFIED_PORTAL_PRODUCT);
    expect(PORTAL_AUTHENTICATOR_PRODUCT).toBe('fes');
  });

  it('coverage のボディは本人キー（memberId）だけを送り、生の uid・電話番号を含まない', () => {
    const body = buildPortalCoverageBody(MEMBER_ID);
    expect(body).toEqual({ product: 'fes', identityKey: MEMBER_ID });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(DEVICE_UID);
    expect(serialized).not.toContain(PHONE);
  });

  it('verify-recovery のボディは契約どおりの形で、生の uid・電話番号を含まない', () => {
    const body = buildPortalRecoveryBody('8KQ3Z9W4MD', '123456', NEW_MEMBER_ID);
    expect(body).toEqual({
      product: 'fes',
      recoveryId: '8KQ3Z9W4MD',
      code: '123456',
      newIdentityKey: NEW_MEMBER_ID,
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(DEVICE_UID);
    expect(serialized).not.toContain(PHONE);
  });
});

describe('parsePortalCoverageResponse', () => {
  it('成功応答をそのまま解釈する', () => {
    expect(
      parsePortalCoverageResponse({
        success: true,
        portalLinked: true,
        authenticatorLinked: true,
        recoveryId: '8KQ3Z-9W4MD',
      }),
    ).toEqual({
      portalLinked: true,
      authenticatorLinked: true,
      recoveryId: '8KQ3Z-9W4MD',
    });
  });

  it('未紐付け・未連携の成功応答も解釈する', () => {
    expect(
      parsePortalCoverageResponse({
        success: true,
        portalLinked: false,
        authenticatorLinked: false,
        recoveryId: null,
      }),
    ).toEqual({ portalLinked: false, authenticatorLinked: false, recoveryId: null });
  });

  it('失敗応答・形崩れは null（連携なし扱い）', () => {
    expect(parsePortalCoverageResponse({ success: false, error: 'x' })).toBeNull();
    expect(parsePortalCoverageResponse(null)).toBeNull();
    expect(parsePortalCoverageResponse({ success: true })).toBeNull();
    expect(
      parsePortalCoverageResponse({
        success: true,
        portalLinked: 'yes',
        authenticatorLinked: true,
        recoveryId: null,
      }),
    ).toBeNull();
  });

  it('isPortalCovered は紐付けと連携の両方が有効なときだけ true', () => {
    expect(
      isPortalCovered({ portalLinked: true, authenticatorLinked: true, recoveryId: 'X' }),
    ).toBe(true);
    expect(
      isPortalCovered({ portalLinked: true, authenticatorLinked: false, recoveryId: null }),
    ).toBe(false);
    expect(isPortalCovered(null)).toBe(false);
  });
});

describe('parsePortalRecoveryResponse', () => {
  it('成功応答は旧本人キーと付け替え結果を返す', () => {
    expect(
      parsePortalRecoveryResponse(200, {
        success: true,
        identityKey: MEMBER_ID,
        rebound: true,
      }),
    ).toEqual({ ok: true, identityKey: MEMBER_ID, rebound: true });
  });

  it('紐付けが無い成功応答は identityKey null', () => {
    expect(
      parsePortalRecoveryResponse(200, { success: true, identityKey: null, rebound: true }),
    ).toEqual({ ok: true, identityKey: null, rebound: true });
  });

  it('429 は locked、400 の失敗は invalid、5xx・形崩れは unavailable', () => {
    expect(parsePortalRecoveryResponse(429, { success: false })).toEqual({
      ok: false,
      reason: 'locked',
    });
    expect(parsePortalRecoveryResponse(400, { success: false, error: 'x' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(parsePortalRecoveryResponse(500, { success: false })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(parsePortalRecoveryResponse(200, null)).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });
});

describe('fetchPortalCoverage', () => {
  it('本家へ x-portal-secret 付きで問い合わせ、結果を返す', async () => {
    const fetchFn = fakeFetch(200, {
      success: true,
      portalLinked: true,
      authenticatorLinked: true,
      recoveryId: '8KQ3Z-9W4MD',
    });
    const coverage = await fetchPortalCoverage(MEMBER_ID, { secret: sec, fetchFn });
    expect(coverage).toEqual({
      portalLinked: true,
      authenticatorLinked: true,
      recoveryId: '8KQ3Z-9W4MD',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PORTAL_COVERAGE_API_URL);
    expect((init.headers as Record<string, string>)['x-portal-secret']).toBe(sec);
    expect(JSON.parse(String(init.body))).toEqual({ product: 'fes', identityKey: MEMBER_ID });
  });

  it('シークレット未設定なら送信せず null', async () => {
    const fetchFn = fakeFetch(200, { success: true });
    await expect(
      fetchPortalCoverage(MEMBER_ID, { secret: null, fetchFn }),
    ).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('通信失敗・エラー応答では null（fail-soft）', async () => {
    const throwing = vi.fn(async () => {
      throw new Error('network down');
    });
    await expect(
      fetchPortalCoverage(MEMBER_ID, { secret: sec, fetchFn: throwing }),
    ).resolves.toBeNull();
    await expect(
      fetchPortalCoverage(MEMBER_ID, {
        secret: sec,
        fetchFn: fakeFetch(500, { success: false }),
      }),
    ).resolves.toBeNull();
  });

  it('本人キーが空なら送信せず null', async () => {
    const fetchFn = fakeFetch(200, { success: true });
    await expect(fetchPortalCoverage('  ', { secret: sec, fetchFn })).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('verifyPortalRecovery', () => {
  it('本家へ問い合わせ、旧本人キーを返す', async () => {
    const fetchFn = fakeFetch(200, { success: true, identityKey: MEMBER_ID, rebound: true });
    const result = await verifyPortalRecovery('8KQ3Z9W4MD', '123456', NEW_MEMBER_ID, {
      secret: sec,
      fetchFn,
    });
    expect(result).toEqual({ ok: true, identityKey: MEMBER_ID, rebound: true });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(PORTAL_VERIFY_RECOVERY_API_URL);
    expect(JSON.parse(String(init.body))).toEqual({
      product: 'fes',
      recoveryId: '8KQ3Z9W4MD',
      code: '123456',
      newIdentityKey: NEW_MEMBER_ID,
    });
  });

  it('本家の 429 は locked として返す', async () => {
    const result = await verifyPortalRecovery('8KQ3Z9W4MD', '123456', NEW_MEMBER_ID, {
      secret: sec,
      fetchFn: fakeFetch(429, { success: false, error: 'locked' }),
    });
    expect(result).toEqual({ ok: false, reason: 'locked' });
  });

  it('シークレット未設定・通信失敗では unavailable（送信しない／fail-soft）', async () => {
    const fetchFn = fakeFetch(200, { success: true });
    await expect(
      verifyPortalRecovery('8KQ3Z9W4MD', '123456', NEW_MEMBER_ID, { secret: null, fetchFn }),
    ).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(fetchFn).not.toHaveBeenCalled();

    const throwing = vi.fn(async () => {
      throw new Error('network down');
    });
    await expect(
      verifyPortalRecovery('8KQ3Z9W4MD', '123456', NEW_MEMBER_ID, {
        secret: sec,
        fetchFn: throwing,
      }),
    ).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});
