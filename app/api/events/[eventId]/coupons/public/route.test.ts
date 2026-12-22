// app/api/events/[eventId]/coupons/public/route.test.ts
// 来場者向けクーポンカタログ: 有効（active）なクーポンだけが返り、
// 非公開のクーポンはクライアントに渡らないことを検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  listCoupons: vi.fn(),
  listExhibitors: vi.fn(),
}));

vi.mock('@/lib/event-store', () => ({
  getEvent: mocks.getEvent,
}));

vi.mock('@/lib/event-coupon', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-coupon')>();
  return {
    ...actual,
    listCoupons: mocks.listCoupons,
    listExhibitors: mocks.listExhibitors,
  };
});

const { GET } = await import('./route');

function request() {
  return new Request('http://localhost/api/events/event-1/coupons/public');
}

function params() {
  return { params: Promise.resolve({ eventId: 'event-1' }) };
}

function coupon(id: string, exhibitorId: string, active = true) {
  return {
    id,
    exhibitorId,
    exhibitorName: `出店者${exhibitorId}`,
    title: `クーポン${id}`,
    description: '',
    titleI18n: {},
    descriptionI18n: {},
    keywords: [],
    active,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getEvent.mockResolvedValue({ id: 'event-1', defaultLocale: 'ja' });
  mocks.listCoupons.mockResolvedValue([
    coupon('c1', 'shop-1'),
    coupon('c2', 'shop-2'),
    coupon('c3', 'shop-1', false),
  ]);
  mocks.listExhibitors.mockResolvedValue([]);
});

describe('GET /api/events/[eventId]/coupons/public', () => {
  it('有効なクーポンだけが返り、非公開のクーポンは返らない', async () => {
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.coupons.map((c: { id: string }) => c.id);
    expect(ids).toEqual(['c1', 'c2']); // c3 は非公開
    expect(body.shops).toEqual([]);
  });

  it('LP風ページを持つ出店者だけが shops に返り、掲載停止中は返らない', async () => {
    const lpPage = {
      catchCopy: '焼きたてを、ステージの合間に',
      shop: {
        sellingPoints: [],
        menuItems: [
          {
            name: '焼きそば',
            description: '',
            price: 800,
            couponPrice: null,
            imageUrl: null,
            badge: '',
          },
        ],
        story: null,
        galleryImages: [],
        shopInfo: {
          hours: '10:00-20:00',
          location: 'フードエリア A-3',
          access: '',
          payment: '',
          period: '',
        },
      },
    };
    mocks.listExhibitors.mockResolvedValue([
      {
        id: 'shop-1',
        name: '出店者shop-1',
        billingSuspended: false,
        imageUrl: 'https://example.com/main.jpg',
        pageStyle: 'lp',
        lpPage,
      },
      {
        id: 'shop-2',
        name: '出店者shop-2',
        billingSuspended: true,
        imageUrl: null,
        pageStyle: 'lp',
        lpPage,
      },
      {
        id: 'shop-3',
        name: '出店者shop-3',
        billingSuspended: false,
        imageUrl: null,
        pageStyle: 'standard',
        lpPage: null,
      },
    ]);
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.shops).toEqual([
      {
        exhibitorId: 'shop-1',
        name: '出店者shop-1',
        imageUrl: 'https://example.com/main.jpg',
        lpPage,
      },
    ]);
  });
});
