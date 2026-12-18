// app/api/ai/v1/me/coupons/route.test.ts
// 自分専用キーのクーポン一覧・作成:
// - 一覧は自社のクーポンだけ（他社は出さない）
// - 作成は発行として確認カード必須（confirmed 無しは 409）
// - 上限等の判定は createCoupon（lib）が正本で、そのエラーを返す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
  createCoupon: vi.fn(),
  listCoupons: vi.fn(),
  countClaimsByExhibitor: vi.fn(),
  recordExhibitorAiLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  createCoupon: mocks.createCoupon,
  listCoupons: mocks.listCoupons,
  countClaimsByExhibitor: mocks.countClaimsByExhibitor,
}));
vi.mock('@/lib/exhibitor-ai-log', () => ({
  recordExhibitorAiLog: mocks.recordExhibitorAiLog,
}));

import { GET, POST } from './route';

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
const otherCoupon = { ...ownCoupon, id: 'coupon-2', exhibitorId: 'exhibitor-2' };

function postRequest(body: unknown) {
  return new Request('http://localhost/api/ai/v1/me/coupons', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireExhibitorAiKey.mockResolvedValue({
    keyId: 'key12345',
    keyLabel: 'テスト',
    eventId: 'event-1',
    event: { id: 'event-1', name: 'テスト展示会', couponCap: 100 },
    exhibitor: { ...exhibitor },
  });
  mocks.listCoupons.mockResolvedValue([ownCoupon, otherCoupon]);
  mocks.countClaimsByExhibitor.mockResolvedValue(
    new Map([['coupon-1', { claimedCount: 3, redeemedCount: 1 }]]),
  );
  mocks.createCoupon.mockResolvedValue(ownCoupon);
  mocks.recordExhibitorAiLog.mockResolvedValue(undefined);
});

describe('GET /api/ai/v1/me/coupons', () => {
  it('自社のクーポンだけを件数つきで返す', async () => {
    const res = await GET(new Request('http://localhost/api/ai/v1/me/coupons'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.coupons).toHaveLength(1);
    expect(body.coupons[0]).toMatchObject({
      id: 'coupon-1',
      claimedCount: 3,
      redeemedCount: 1,
    });
    expect(body.totalCouponCount).toBe(2);
    expect(body.couponCap).toBe(100);
  });
});

describe('POST /api/ai/v1/me/coupons', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(postRequest({ title: 'x', confirmed: true }));
    expect(res.status).toBe(401);
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('confirmed が無ければ 409 で内容を返し、作成しない', async () => {
    const res = await POST(postRequest({ title: 'ドリンク1杯無料' }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.coupon.title).toBe('ドリンク1杯無料');
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('confirmed: true で自社のクーポンを作成する（exhibitorId はキーから）', async () => {
    const res = await POST(
      postRequest({
        title: 'ドリンク1杯無料',
        description: 'ブースで使える',
        keywords: ['飲み物'],
        exhibitorId: 'exhibitor-2',
        confirmed: true,
      }),
    );
    expect(res.status).toBe(201);
    expect(mocks.createCoupon).toHaveBeenCalledWith('event-1', {
      exhibitorId: 'exhibitor-1',
      title: 'ドリンク1杯無料',
      description: 'ブースで使える',
      keywords: ['飲み物'],
    });
  });

  it('タイトル無しは 400、imageUrl は 400', async () => {
    expect((await POST(postRequest({ confirmed: true }))).status).toBe(400);
    expect(
      (
        await POST(
          postRequest({
            title: 'x',
            imageUrl: 'https://example.com/a.png',
            confirmed: true,
          }),
        )
      ).status,
    ).toBe(400);
    expect(mocks.createCoupon).not.toHaveBeenCalled();
  });

  it('上限到達などの lib エラーは 400 で返す', async () => {
    mocks.createCoupon.mockRejectedValue(
      new Error('クーポンはイベント全体で最大100件までです'),
    );
    const res = await POST(postRequest({ title: 'x', confirmed: true }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('最大100件');
  });

  it('掲載停止中は作成できるが summary で表示されないことを伝える', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      keyId: 'key12345',
      keyLabel: 'テスト',
      eventId: 'event-1',
      event: { id: 'event-1', name: 'テスト展示会', couponCap: 100 },
      exhibitor: { ...exhibitor, billingSuspended: true },
    });
    const res = await POST(postRequest({ title: 'x', confirmed: true }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.summary).toContain('掲載停止中');
  });
});
