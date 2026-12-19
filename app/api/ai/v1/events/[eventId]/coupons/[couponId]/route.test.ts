// app/api/ai/v1/events/[eventId]/coupons/[couponId]/route.test.ts
// AI編集: クーポン1件 API
// - 非公開→公開は confirmed:true が無ければ409
// - 非公開化と内容変更は確認なしでできる
// - 削除は確認必須。取得記録があるクーポンは409で非公開化へ案内する
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getCoupon: vi.fn(),
  updateCoupon: vi.fn(),
  deleteCoupon: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  getCoupon: mocks.getCoupon,
  updateCoupon: mocks.updateCoupon,
  deleteCoupon: mocks.deleteCoupon,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { DELETE, PUT } from './route';

const EVENT_ID = 'event-1';
const COUPON_ID = 'coupon-1';
const params = {
  params: Promise.resolve({ eventId: EVENT_ID, couponId: COUPON_ID }),
};

function coupon(partial: Record<string, unknown> = {}) {
  return {
    id: COUPON_ID,
    exhibitorId: 'shop-1',
    exhibitorName: 'たこ焼き八福',
    title: '100円引き',
    description: 'たこ焼き100円引き',
    titleI18n: {},
    descriptionI18n: {},
    keywords: ['たこ焼き'],
    active: false,
    ...partial,
  };
}

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      ownerUid: 'owner-1',
      finalizedAt: null,
      ...partial,
    },
  });
}

function request(method: string, body?: unknown, query = '') {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/coupons/${COUPON_ID}${query}`,
    {
      method,
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.getCoupon.mockResolvedValue(coupon());
  mocks.updateCoupon.mockImplementation(
    async (_eventId: string, _couponId: string, input: Record<string, unknown>) =>
      coupon({
        title: (input.title as string | undefined) ?? '100円引き',
        active: (input.active as boolean | undefined) ?? false,
      }),
  );
  mocks.deleteCoupon.mockResolvedValue({ ok: true, coupon: coupon() });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('PUT coupons/[couponId]', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await PUT(request('PUT', { active: true }), params);
    expect(res.status).toBe(401);
    expect(mocks.getCoupon).not.toHaveBeenCalled();
  });

  it('非公開から公開への変更は確認なしでは409で止まる', async () => {
    const res = await PUT(request('PUT', { active: true }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingCoupon.active).toBe(true);
    expect(body.summary).toContain('公開します');
    expect(mocks.updateCoupon).not.toHaveBeenCalled();
  });

  it('公開は confirmed:true で保存できる', async () => {
    const res = await PUT(
      request('PUT', { active: true, confirmed: true }),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coupon.active).toBe(true);
    expect(body.summary).toContain('公開中');
    expect(mocks.updateCoupon).toHaveBeenCalledWith(EVENT_ID, COUPON_ID, {
      title: undefined,
      description: undefined,
      keywords: undefined,
      active: true,
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ target: `coupons/${COUPON_ID}` }),
    );
  });

  it('非公開化は確認なしでできる', async () => {
    mocks.getCoupon.mockResolvedValue(coupon({ active: true }));
    const res = await PUT(request('PUT', { active: false }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coupon.active).toBe(false);
    expect(body.summary).toContain('非公開');
    expect(mocks.updateCoupon).toHaveBeenCalledWith(
      EVENT_ID,
      COUPON_ID,
      expect.objectContaining({ active: false }),
    );
  });

  it('内容だけの変更は公開状態を変えず確認なしでできる', async () => {
    const res = await PUT(request('PUT', { title: '200円引き' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coupon.title).toBe('200円引き');
    expect(body.coupon.active).toBe(false);
    expect(mocks.updateCoupon).toHaveBeenCalledWith(
      EVENT_ID,
      COUPON_ID,
      expect.objectContaining({ title: '200円引き', active: undefined }),
    );
  });

  it('画像指定・空タイトル・変更なしは400', async () => {
    for (const body of [
      { imageUrl: 'https://example.com/a.png' },
      { title: ' ' },
      {},
    ]) {
      const res = await PUT(request('PUT', body), params);
      expect(res.status).toBe(400);
    }
    expect(mocks.updateCoupon).not.toHaveBeenCalled();
  });

  it('クーポンが無ければ404', async () => {
    mocks.getCoupon.mockResolvedValue(null);
    const res = await PUT(request('PUT', { title: 'x' }), params);
    expect(res.status).toBe(404);
  });

  it('終了処理済みイベントは409', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await PUT(request('PUT', { title: 'x' }), params);
    expect(res.status).toBe(409);
    expect(mocks.getCoupon).not.toHaveBeenCalled();
  });
});

describe('DELETE coupons/[couponId]', () => {
  it('確認なしでは409で止まり、削除しない', async () => {
    const res = await DELETE(request('DELETE', {}), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingCoupon.id).toBe(COUPON_ID);
    expect(body.summary).toContain('削除します');
    expect(mocks.deleteCoupon).not.toHaveBeenCalled();
  });

  it('確認済みなら削除し、履歴に残す', async () => {
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.coupon.id).toBe(COUPON_ID);
    expect(mocks.deleteCoupon).toHaveBeenCalledWith(EVENT_ID, COUPON_ID);
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete', target: `coupons/${COUPON_ID}` }),
    );
  });

  it('クエリ confirmed=true でも削除できる', async () => {
    const res = await DELETE(
      request('DELETE', undefined, '?confirmed=true'),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.deleteCoupon).toHaveBeenCalledWith(EVENT_ID, COUPON_ID);
  });

  it('取得記録があるクーポンは409で件数を返し、非公開化を案内する', async () => {
    mocks.deleteCoupon.mockResolvedValue({
      ok: false,
      reason: 'has-claims',
      coupon: coupon(),
      claimedCount: 5,
      redeemedCount: 2,
    });
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.claimedCount).toBe(5);
    expect(body.redeemedCount).toBe(2);
    expect(body.error).toContain('active: false');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('削除時に見つからなければ404', async () => {
    mocks.deleteCoupon.mockResolvedValue({ ok: false, reason: 'not-found' });
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(404);
  });
});
