// app/api/ai/v1/events/[eventId]/push/[campaignId]/route.test.ts
// AI編集: プッシュ取消・削除 API
// - 予約中は取消、取消済み・失敗は削除、送信中・送信済みは409
// - どちらも confirmed:true が無ければ 409 + 要約で止まる
// - 終了処理済みイベントは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getCampaign: vi.fn(),
  cancelCampaign: vi.fn(),
  deleteCampaign: vi.fn(),
  evaluateCampaignRemoval: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-push', () => ({
  getCampaign: mocks.getCampaign,
  cancelCampaign: mocks.cancelCampaign,
  deleteCampaign: mocks.deleteCampaign,
  evaluateCampaignRemoval: mocks.evaluateCampaignRemoval,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { DELETE } from './route';

const EVENT_ID = 'event-1';
const CAMPAIGN_ID = 'campaign-1';
const params = {
  params: Promise.resolve({ eventId: EVENT_ID, campaignId: CAMPAIGN_ID }),
};

function campaign(partial: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    title: '開門のお知らせ',
    body: '9時に開門します',
    status: 'scheduled',
    scheduledAt: '2026-12-31T09:00',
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

function deleteRequest(body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/push/${CAMPAIGN_ID}`,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.evaluateCampaignRemoval.mockImplementation((status: string) => {
    if (status === 'scheduled') return 'cancel';
    if (status === 'cancelled' || status === 'failed') return 'delete';
    return 'blocked';
  });
  mocks.getCampaign.mockResolvedValue(campaign());
  mocks.cancelCampaign.mockResolvedValue(
    campaign({ status: 'cancelled' }),
  );
  mocks.deleteCampaign.mockResolvedValue(campaign({ status: 'cancelled' }));
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('DELETE push/[campaignId]', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(401);
    expect(mocks.getCampaign).not.toHaveBeenCalled();
  });

  it('予約中の取消は確認なしでは409で止まる', async () => {
    const res = await DELETE(deleteRequest({}), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingCampaign).toMatchObject({
      id: CAMPAIGN_ID,
      title: '開門のお知らせ',
      status: 'scheduled',
      scheduledAt: '2026-12-31T09:00',
    });
    expect(body.summary).toContain('予約配信を取り消します');
    expect(mocks.cancelCampaign).not.toHaveBeenCalled();
    expect(mocks.deleteCampaign).not.toHaveBeenCalled();
  });

  it('予約中は確認済みで取消し、履歴に残す', async () => {
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaign.status).toBe('cancelled');
    expect(body.summary).toContain('取り消しました');
    expect(mocks.cancelCampaign).toHaveBeenCalledWith(EVENT_ID, CAMPAIGN_ID);
    expect(mocks.deleteCampaign).not.toHaveBeenCalled();
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete', target: 'push' }),
    );
  });

  it('取消済みは確認済みで削除する', async () => {
    mocks.getCampaign.mockResolvedValue(campaign({ status: 'cancelled' }));
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.summary).toContain('削除しました');
    expect(mocks.deleteCampaign).toHaveBeenCalledWith(EVENT_ID, CAMPAIGN_ID);
    expect(mocks.cancelCampaign).not.toHaveBeenCalled();
  });

  it('失敗した配信の削除も確認なしでは止まる', async () => {
    mocks.getCampaign.mockResolvedValue(campaign({ status: 'failed' }));
    const res = await DELETE(deleteRequest(), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.summary).toContain('配信を削除します');
    expect(mocks.deleteCampaign).not.toHaveBeenCalled();
  });

  it('送信済み・送信中は確認済みでも409で止める', async () => {
    for (const status of ['sent', 'sending']) {
      mocks.getCampaign.mockResolvedValue(campaign({ status }));
      const res = await DELETE(deleteRequest({ confirmed: true }), params);
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.confirmationRequired).toBeUndefined();
      expect(body.error).toContain('履歴として残る');
    }
    expect(mocks.cancelCampaign).not.toHaveBeenCalled();
    expect(mocks.deleteCampaign).not.toHaveBeenCalled();
  });

  it('配信が無ければ404', async () => {
    mocks.getCampaign.mockResolvedValue(null);
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(404);
  });

  it('終了処理済みイベントは409で、配信取得へ進まない', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await DELETE(deleteRequest({ confirmed: true }), params);
    expect(res.status).toBe(409);
    expect(mocks.getCampaign).not.toHaveBeenCalled();
  });
});
