// app/api/ai/v1/events/[eventId]/push/send/route.test.ts
// AI編集: プッシュ即時送信 API
// - 送信は取り消せないため confirmed:true が無ければ 409 + 要約
// - 確認済みなら管理画面と同じ作成→実行経路を通し、履歴に残す
// - 実行失敗は 502、終了処理済みは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  createCampaignRecord: vi.fn(),
  executeCampaign: vi.fn(),
  getCampaign: vi.fn(),
  jstDateTimeString: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-push', () => ({
  createCampaignRecord: mocks.createCampaignRecord,
  executeCampaign: mocks.executeCampaign,
  getCampaign: mocks.getCampaign,
  jstDateTimeString: mocks.jstDateTimeString,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { POST } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      ownerUid: 'owner-1',
      finalizedAt: null,
      channels: [{ id: 'ch1', name: 'ステージ' }],
      ...partial,
    },
  });
}

function postRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/push/send`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.jstDateTimeString.mockReturnValue('2026-12-31T09:00');
  mocks.createCampaignRecord.mockResolvedValue({
    id: 'campaign-1',
    title: '開門のお知らせ',
  });
  mocks.executeCampaign.mockResolvedValue({ sent: true, sentCount: 123 });
  mocks.getCampaign.mockResolvedValue({
    id: 'campaign-1',
    title: '開門のお知らせ',
    status: 'sent',
    sentCount: 123,
  });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('POST push/send', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(postRequest({ title: 'x', body: 'y' }), params);
    expect(res.status).toBe(401);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });

  it('確認なしでは409で止まり、配信レコードを作らない', async () => {
    const res = await POST(
      postRequest({ title: '開門のお知らせ', body: '9時に開門します' }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingPush).toEqual({
      title: '開門のお知らせ',
      body: '9時に開門します',
      channelId: null,
    });
    expect(body.summary).toContain('開門のお知らせ');
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
    expect(mocks.executeCampaign).not.toHaveBeenCalled();
  });

  it('確認済みなら即時配信を作成・実行し、履歴に残す', async () => {
    const res = await POST(
      postRequest({
        title: '開門のお知らせ',
        body: '9時に開門します',
        confirmed: true,
      }),
      params,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.campaign.id).toBe('campaign-1');
    expect(body.summary).toContain('購読者123人');
    expect(mocks.createCampaignRecord).toHaveBeenCalledWith(EVENT_ID, {
      title: '開門のお知らせ',
      body: '9時に開門します',
      kind: 'instant',
      scheduledAt: '2026-12-31T09:00',
      ownerUid: 'owner-1',
      channelId: null,
      channelName: null,
    });
    expect(mocks.executeCampaign).toHaveBeenCalledWith(EVENT_ID, 'campaign-1');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'send', target: 'push' }),
    );
  });

  it('実行失敗は502で返し、成功履歴にしない', async () => {
    mocks.executeCampaign.mockResolvedValue({
      sent: false,
      reason: '購読者がいません',
    });
    mocks.getCampaign.mockResolvedValue({
      id: 'campaign-1',
      title: '開門のお知らせ',
      status: 'failed',
    });
    const res = await POST(
      postRequest({ title: '開門のお知らせ', body: '本文', confirmed: true }),
      params,
    );
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toContain('購読者がいません');
    expect(body.campaign.status).toBe('failed');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('タイトルまたは本文が無ければ400', async () => {
    const res = await POST(
      postRequest({ title: ' ', body: '本文', confirmed: true }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });

  it('channelId 指定でチャンネル宛てに送る', async () => {
    const res = await POST(
      postRequest({
        title: '開門のお知らせ',
        body: '9時に開門します',
        confirmed: true,
        channelId: 'ch1',
      }),
      params,
    );
    expect(res.status).toBe(201);
    expect(mocks.createCampaignRecord).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ channelId: 'ch1', channelName: 'ステージ' }),
    );
  });

  it('存在しない channelId は400で送らない', async () => {
    const res = await POST(
      postRequest({
        title: '開門のお知らせ',
        body: '9時に開門します',
        confirmed: true,
        channelId: 'nope',
      }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await POST(
      postRequest({ title: 'x', body: 'y', confirmed: true }),
      params,
    );
    expect(res.status).toBe(409);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });
});
