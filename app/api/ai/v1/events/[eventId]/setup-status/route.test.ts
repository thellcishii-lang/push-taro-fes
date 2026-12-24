// app/api/ai/v1/events/[eventId]/setup-status/route.test.ts
// セットアップ状況 API の検証: AI編集キーが要ること、実データから
// 導いた状況と次項目が返ること。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  listExhibitors: vi.fn(),
  listCoupons: vi.fn(),
  listTimetableEntries: vi.fn(),
  listInfoPdfs: vi.fn(),
  listCampaigns: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  listExhibitors: mocks.listExhibitors,
  listCoupons: mocks.listCoupons,
}));
vi.mock('@/lib/event-timetable', () => ({
  listTimetableEntries: mocks.listTimetableEntries,
}));
vi.mock('@/lib/event-info', () => ({
  listInfoPdfs: mocks.listInfoPdfs,
}));
vi.mock('@/lib/event-push', () => ({
  listCampaigns: mocks.listCampaigns,
}));

const { GET } = await import('./route');
const { APP_ORIGIN } = await import('@/lib/app-origin');
const { emptyEventChatSettings } = await import('@/lib/event-chat-settings');

function request() {
  return new Request('http://localhost/api/ai/v1/events/event-1/setup-status', {
    headers: { 'X-AI-Key': 'pta_test' },
  });
}

function params() {
  return { params: Promise.resolve({ eventId: 'event-1' }) };
}

beforeEach(() => {
  mocks.requireAiEditKey.mockReset();
  mocks.requireAiEditKey.mockResolvedValue({
    event: {
      id: 'event-1',
      name: 'テストフェス',
      status: 'draft',
      startDate: '2026-11-07',
      endDate: '2026-11-09',
      channels: [],
      venueMap: null,
      pins: [],
      bandDisplayName: null,
      appIconUrl: null,
      links: [],
      admissionQrEnabled: false,
      chat: emptyEventChatSettings(),
    },
  });
  mocks.listExhibitors.mockReset().mockResolvedValue([]);
  mocks.listCoupons.mockReset().mockResolvedValue([]);
  mocks.listTimetableEntries.mockReset().mockResolvedValue([]);
  mocks.listInfoPdfs.mockReset().mockResolvedValue([]);
  mocks.listCampaigns.mockReset().mockResolvedValue([]);
});

describe('GET setup-status', () => {
  it('キーが無効ならガードのエラーが返る', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await GET(request(), params());
    expect(res.status).toBe(401);
  });

  it('実データから導いた状況と next・summary が返る', async () => {
    const res = await GET(request(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.event).toEqual({
      id: 'event-1',
      name: 'テストフェス',
      status: 'draft',
    });
    expect(body.next.key).toBe('timetable');
    expect(body.progress.requiredTotal).toBe(6);
    expect(body.summary).toContain('タイムテーブル');
    // 応答内のURLは公開 origin（localhost は内部ホスト扱いで
    // 本番 origin に倒れる。内部ホスト漏れ修正 2026-12-24）
    expect(body.links.visitor).toBe(`${APP_ORIGIN}/e/event-1`);
    expect(body.links.console).toBe(`${APP_ORIGIN}/event-admin/event-1`);
  });
});
