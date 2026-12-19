// app/api/ai/v1/events/[eventId]/event-settings/route.test.ts
// AI編集: イベント設定 API
// - 状態変更は confirmed:true が無ければ 409 + 要約で止まる
// - 契約枠（購読者上限・クーポン上限）と終了（ended）は 400
// - 片方だけの日付変更でも現在値と合わせた前後関係を検証する
// - 終了処理済みイベントは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-store', () => ({
  getEvent: mocks.getEvent,
  updateEvent: mocks.updateEvent,
}));
vi.mock('@/lib/event-ai-edit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-ai-edit')>();
  return { ...actual, recordAiEditLog: mocks.recordAiEditLog };
});

import { GET, PUT } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function baseEvent(partial: Record<string, unknown> = {}) {
  return {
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
    bandDisplayName: null,
    couponCap: 100,
    chat: {},
    backupRetentionDays: 30,
    status: 'draft',
    lastResetDate: null,
    finalizedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  };
}

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: baseEvent(partial),
  });
}

function putRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/event-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.updateEvent.mockResolvedValue(undefined);
  mocks.getEvent.mockResolvedValue(baseEvent({ name: '春の展示会' }));
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET event-settings', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
  });

  it('設定と契約枠（読み取り専用）を分けて返す', async () => {
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.name).toBe('テスト展示会');
    expect(body.settings).not.toHaveProperty('subscriberCap');
    expect(body.settings).not.toHaveProperty('couponCap');
    expect(body.subscriberCap).toBe(50000);
    expect(body.couponCap).toBe(100);
  });
});

describe('PUT event-settings', () => {
  it('通常の変更は保存し、変更要約と履歴を残す', async () => {
    const res = await PUT(putRequest({ name: ' 春の展示会 ' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      name: '春の展示会',
    });
    expect(body.settings.name).toBe('春の展示会');
    expect(body.changes).toContain('イベント名を「春の展示会」に変更しました');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ target: 'event-settings', action: 'update' }),
    );
  });

  it('状態変更は確認なしでは409で止まり、保存しない', async () => {
    const res = await PUT(putRequest({ status: 'live' }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingSettings.status).toBe('live');
    expect(body.summary).toContain('開催中');
    expect(mocks.updateEvent).not.toHaveBeenCalled();
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('状態変更は confirmed:true で保存できる', async () => {
    mocks.getEvent.mockResolvedValue(baseEvent({ status: 'live' }));
    const res = await PUT(
      putRequest({ status: 'live', confirmed: true }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      status: 'live',
    });
    const body = await res.json();
    expect(body.settings.status).toBe('live');
  });

  it('契約枠の変更は400で止める', async () => {
    const res = await PUT(putRequest({ subscriberCap: 100000 }), params);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('契約枠');
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('終了（ended）への変更は400で止める', async () => {
    const res = await PUT(
      putRequest({ status: 'ended', confirmed: true }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('片方だけの日付変更でも現在値と合わせた前後関係を検証する', async () => {
    const res = await PUT(putRequest({ endDate: '2026-12-30' }), params);
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('変更項目が無ければ400', async () => {
    const res = await PUT(putRequest({ confirmed: true }), params);
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await PUT(putRequest({ name: 'x' }), params);
    expect(res.status).toBe(409);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });
});
