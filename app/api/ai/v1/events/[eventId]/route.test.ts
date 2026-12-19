// app/api/ai/v1/events/[eventId]/route.test.ts
// AI編集: イベント現状まとめ API（読み取り専用）
// - イベント設定・来場者画面設定・チャット設定・件数・出店者一覧を
//   1回で返す（クーポン作成に要る exhibitorId の入口）
// - 契約枠は読み取り専用として分け、表示名の解決値も返す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  listExhibitors: vi.fn(),
  listCoupons: vi.fn(),
  listCampaigns: vi.fn(),
  listThreadsAwaitingAiReply: vi.fn(),
  findOrganizerByOwnerUid: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  listExhibitors: mocks.listExhibitors,
  listCoupons: mocks.listCoupons,
}));
vi.mock('@/lib/event-push', () => ({
  listCampaigns: mocks.listCampaigns,
}));
vi.mock('@/lib/event-chat-store', () => ({
  listThreadsAwaitingAiReply: mocks.listThreadsAwaitingAiReply,
}));
vi.mock('@/lib/event-timetable', () => ({
  listTimetableEntries: vi.fn(async () => []),
}));
vi.mock('@/lib/organizers', () => ({
  findOrganizerByOwnerUid: mocks.findOrganizerByOwnerUid,
}));

import { GET } from './route';
import { emptyEventChatSettings } from '@/lib/event-chat-settings';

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

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      name: 'テスト展示会',
      ownerUid: 'owner-1',
      startDate: '2026-12-31',
      endDate: '2027-01-02',
      resetMode: 'full-daily',
      resetTime: '04:00',
      subscriberCap: 50000,
      defaultLocale: 'ja',
      admissionQrEnabled: false,
      links: [],
      appIconUrl: null,
  channels: [],
  venueMap: null,
  pins: [],
      bandDisplayName: null,
      couponCap: 100,
      chat: emptyEventChatSettings(),
      backupRetentionDays: 30,
      status: 'live',
      lastResetDate: null,
      finalizedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      ...partial,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.listExhibitors.mockResolvedValue([
    exhibitor(),
    exhibitor({ id: 'shop-2', name: '停止中の店', billingSuspended: true }),
  ]);
  mocks.listCoupons.mockResolvedValue([
    { id: 'coupon-1', active: true },
    { id: 'coupon-2', active: false },
    { id: 'coupon-3', active: true },
  ]);
  mocks.listCampaigns.mockResolvedValue([
    { id: 'push-1', status: 'scheduled' },
    { id: 'push-2', status: 'sent' },
    { id: 'push-3', status: 'cancelled' },
    { id: 'push-4', status: 'sent' },
  ]);
  mocks.listThreadsAwaitingAiReply.mockResolvedValue([
    { id: 'thread-1' },
    { id: 'thread-2' },
  ]);
  mocks.findOrganizerByOwnerUid.mockResolvedValue({
    billingOptionEnabled: true,
  });
});

describe('GET /api/ai/v1/events/[eventId]', () => {
  it('ガードで弾かれたらそのまま返し、一覧取得へ進まない', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
    expect(mocks.listExhibitors).not.toHaveBeenCalled();
  });

  it('設定・件数・出店者一覧をまとめて返す', async () => {
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.event).toMatchObject({
      id: EVENT_ID,
      name: 'テスト展示会',
      status: 'live',
      couponCap: 100,
      subscriberCap: 50000,
      finalizedAt: null,
    });
    expect(body.event).not.toHaveProperty('ownerUid');
    expect(body.visitorSettings).toEqual({
      bandDisplayName: null,
      bandDisplayNameResolved: 'テスト展示会',
      appIconUrl: null,
    });
    expect(body.billingOptionEnabled).toBe(true);
    expect(body.channels).toEqual([]);
    expect(body.counts).toEqual({
      exhibitors: 2,
      coupons: 3,
      couponsActive: 2,
      pushScheduled: 1,
      pushSent: 2,
      pushCancelled: 1,
      chatAwaitingReply: 2,
      timetableEntries: 0,
    });
    expect(body.exhibitors).toEqual([
      {
        id: 'shop-1',
        name: 'たこ焼き八福',
        email: 'shop@example.com',
        hasAccessCode: true,
        billingSuspended: false,
      },
      {
        id: 'shop-2',
        name: '停止中の店',
        email: 'shop@example.com',
        hasAccessCode: true,
        billingSuspended: true,
      },
    ]);
    expect(mocks.listThreadsAwaitingAiReply).toHaveBeenCalledWith(EVENT_ID, 20);
  });

  it('表示名が設定されていれば解決値に表示名を返す', async () => {
    guardOk({ bandDisplayName: '春の展示会', appIconUrl: 'https://example.com/icon.png' });
    mocks.findOrganizerByOwnerUid.mockResolvedValue(null);
    const res = await GET(new Request('http://localhost/x'), params);
    const body = await res.json();
    expect(body.visitorSettings.bandDisplayNameResolved).toBe('春の展示会');
    expect(body.visitorSettings.appIconUrl).toBe('https://example.com/icon.png');
    expect(body.billingOptionEnabled).toBe(false);
  });
});
