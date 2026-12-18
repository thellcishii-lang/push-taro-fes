// app/api/ai/v1/me/coupons/[couponId]/route.test.ts
// 自分専用キーのクーポン変更・削除:
// - 他社のクーポンは存在を隠して 404
// - 変更はタイトル・説明・キーワードだけ（active は 400）
// - 削除は確認カード必須（confirmed 無しは 409）、取得記録が
//   残るものは履歴保護で 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
  getCoupon: vi.fn(),
  updateCoupon: vi.fn(),
  deleteCoupon: vi.fn(),
  recordExhibitorAiLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  getCoupon: mocks.getCoupon,
  updateCoupon: mocks.updateCoupon,
  deleteCoupon: mocks.deleteCoupon,
}));
vi.mock('@/lib/exhibitor-ai-log', () => ({
  recordExhibitorAiLog: mocks.recordExhibitorAiLog,
}));

import { DELETE, PUT } from './route';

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

const ownCoupon = {
  id: 'coupon-1',
  exhibitorId: 'exhibitor-1',
  exhibitorName: '株式会社アルファ',
  title: 'ドリンク1杯無料',
  description: '',
  titleI18n: {},
  descriptionI18n: {},
  keywords: [],
  active: true,
};

const params = { params: Promise.resolve({ couponId: 'coupon-1' }) };

function putRequest(body: unknown) {
  return new Request('http://localhost/api/ai/v1/me/coupons/coupon-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: JSON.stringify(body),
  });
}

function deleteRequest(body?: unknown, query = '') {
  return new Request(`http://localhost/api/ai/v1/me/coupons/coupon-1${query}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireExhibitorAiKey.mockResolvedValue({
    keyId: 'key12345',
    keyLabel: 'テスト',
    eventId: 'event-1',
    event: { id: 'event-1', name: 'テスト展示会' },
    exhibitor: { ...exhibitor },
  });
  mocks.getCoupon.mockResolvedValue(ownCoupon);
  mocks.updateCoupon.mockResolvedValue({ ...ownCoupon, title: '新タイトル' });
  mocks.deleteCoupon.mockResolvedValue({ ok: true, coupon: ownCoupon });
  mocks.recordExhibitorAiLog.mockResolvedValue(undefined);
});

describe('PUT /api/ai/v1/me/coupons/[couponId]', () => {
  it('自社のクーポンを変更する', async () => {
    const res = await PUT(putRequest({ title: '新タイトル' }), params);
    expect(res.status).toBe(200);
    expect(mocks.updateCoupon).toHaveBeenCalledWith('event-1', 'coupon-1', {
      title: '新タイトル',
      description: undefined,
      keywords: undefined,
    });
  });

  it('他社のクーポンは 404 で存在を隠す', async () => {
    mocks.getCoupon.mockResolvedValue({ ...ownCoupon, exhibitorId: 'exhibitor-2' });
    const res = await PUT(putRequest({ title: 'x' }), params);
    expect(res.status).toBe(404);
    expect(mocks.updateCoupon).not.toHaveBeenCalled();
  });

  it('active の変更と imageUrl は 400', async () => {
    expect((await PUT(putRequest({ active: false }), params)).status).toBe(400);
    expect(
      (await PUT(putRequest({ imageUrl: 'https://example.com/a.png' }), params))
        .status,
    ).toBe(400);
    expect(mocks.updateCoupon).not.toHaveBeenCalled();
  });

  it('変更項目が無ければ 400', async () => {
    const res = await PUT(putRequest({}), params);
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/ai/v1/me/coupons/[couponId]', () => {
  it('confirmed が無ければ 409 で対象を返し、削除しない', async () => {
    const res = await DELETE(deleteRequest(), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.coupon.id).toBe('coupon-1');
    expect(mocks.deleteCoupon).not.toHaveBeenCalled();
  });

  it('confirmed: true で削除する（body とクエリの両方）', async () => {
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(200);
    expect(mocks.deleteCoupon).toHaveBeenCalledWith('event-1', 'coupon-1');
    const res2 = await DELETE(deleteRequest(undefined, '?confirmed=true'), params);
    expect(res2.status).toBe(200);
  });

  it('他社のクーポンは 404', async () => {
    mocks.getCoupon.mockResolvedValue({ ...ownCoupon, exhibitorId: 'exhibitor-2' });
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(404);
    expect(mocks.deleteCoupon).not.toHaveBeenCalled();
  });

  it('取得記録が残るクーポンは 409 で件数を返す', async () => {
    mocks.deleteCoupon.mockResolvedValue({
      ok: false,
      reason: 'has-claims',
      coupon: ownCoupon,
      claimedCount: 3,
      redeemedCount: 1,
    });
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('取得3件');
  });
});

describe('認証', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが正しくありません' }, { status: 401 }),
    });
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(401);
    expect(mocks.getCoupon).not.toHaveBeenCalled();
  });
});
