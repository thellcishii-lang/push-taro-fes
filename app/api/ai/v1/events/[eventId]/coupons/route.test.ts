// app/api/ai/v1/events/[eventId]/coupons/route.test.ts
// AI編集: クーポン作成 API
// - EVENTのクーポンは作成と同時に公開されるため、作成は確認必須
// - 出店者404は確認409より先に返す
// - 掲載停止中の出店者では作成できても要約で表示されない旨を伝える
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  createCoupon: vi.fn(),
  getExhibitor: vi.fn(),
  listCoupons: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  createCoupon: mocks.createCoupon,
  getExhibitor: mocks.getExhibitor,
  listCoupons: mocks.listCoupons,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { GET, POST } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function exhibitor(partial: Record<string, unknown> = {}) {
  return {
    id: 'shop-1',
    name: 'たこ焼き八福',
    email: 'shop@example.com',
    hasAccessCode: true,
    lang: 'ja',
    billingSuspended: false,
    chatComment: '',
    chatIconUrl: null,
    chatActive: false,
    ...partial,
  };
}

function coupon(partial: Record<string, unknown> = {}) {
  return {
    id: 'coupon-1',
    exhibitorId: 'shop-1',
    exhibitorName: 'たこ焼き八福',
    title: '100円引き',
    description: 'たこ焼き100円引き',
    titleI18n: {},
    descriptionI18n: {},
    keywords: ['たこ焼き'],
    active: true,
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

function postRequest(body: unknown) {
  return new Request(`http://localhost/api/ai/v1/events/${EVENT_ID}/coupons`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.getExhibitor.mockResolvedValue(exhibitor());
  mocks.createCoupon.mockResolvedValue(coupon());
  mocks.listCoupons.mockResolvedValue([coupon()]);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET coupons', () => {
  it('クーポン一覧を返す', async () => {
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coupons).toHaveLength(1);
    expect(body.coupons[0].id).toBe('coupon-1');
  });
});

describe('POST coupons', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(
      postRequest({ exhibitorId: 'shop-1', title: '100円引き' }),
      params,
    );
    expect(res.status).toBe(401);
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('確認なしでは409で止まり、作成しない', async () => {
    const res = await POST(
      postRequest({
        exhibitorId: 'shop-1',
        title: '100円引き',
        description: 'たこ焼き100円引き',
        keywords: ['たこ焼き', 123],
      }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingCoupon).toEqual({
      exhibitorId: 'shop-1',
      exhibitorName: 'たこ焼き八福',
      title: '100円引き',
      description: 'たこ焼き100円引き',
      keywords: ['たこ焼き'],
    });
    expect(body.summary).toContain('作成と同時に公開');
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('出店者が無ければ確認より先に404を返す', async () => {
    mocks.getExhibitor.mockResolvedValue(null);
    const res = await POST(
      postRequest({ exhibitorId: 'missing', title: '100円引き' }),
      params,
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.confirmationRequired).toBeUndefined();
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('確認済みなら作成し、公開中として要約する', async () => {
    const res = await POST(
      postRequest({
        exhibitorId: 'shop-1',
        title: '100円引き',
        description: 'たこ焼き100円引き',
        keywords: ['たこ焼き'],
        confirmed: true,
      }),
      params,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.coupon.id).toBe('coupon-1');
    expect(body.summary).toContain('公開中');
    expect(mocks.createCoupon).toHaveBeenCalledWith(EVENT_ID, {
      exhibitorId: 'shop-1',
      title: '100円引き',
      description: 'たこ焼き100円引き',
      keywords: ['たこ焼き'],
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'create', target: 'coupons' }),
    );
  });

  it('掲載停止中の出店者では表示されない旨を要約に入れる', async () => {
    mocks.getExhibitor.mockResolvedValue(
      exhibitor({ billingSuspended: true }),
    );
    const res = await POST(
      postRequest({
        exhibitorId: 'shop-1',
        title: '100円引き',
        confirmed: true,
      }),
      params,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.summary).toContain('掲載停止中');
    expect(body.summary).toContain('表示されていません');
  });

  it('画像指定と必須不足は400', async () => {
    const imageRes = await POST(
      postRequest({
        exhibitorId: 'shop-1',
        title: '100円引き',
        imageUrl: 'https://example.com/a.png',
        confirmed: true,
      }),
      params,
    );
    expect(imageRes.status).toBe(400);

    const missingRes = await POST(postRequest({ title: '100円引き' }), params);
    expect(missingRes.status).toBe(400);
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409で、出店者取得へ進まない', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await POST(
      postRequest({ exhibitorId: 'shop-1', title: 'x', confirmed: true }),
      params,
    );
    expect(res.status).toBe(409);
    expect(mocks.getExhibitor).not.toHaveBeenCalled();
  });
});
