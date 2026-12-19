// app/api/ai/v1/events/[eventId]/exhibitors/[exhibitorId]/route.test.ts
// AI編集: 出店者1件 API
// - PATCH は name/email だけ。パスワード再発行は管理画面専用で400
// - PATCH は省略項目を現在値で補って既存の更新経路へ渡す
// - DELETE は confirmed:true が無ければ409、履歴ありは既存ガードの409を返す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getExhibitor: vi.fn(),
  listExhibitors: vi.fn(),
  registerExhibitor: vi.fn(),
  updateExhibitorProfile: vi.fn(),
  deleteExhibitor: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  getExhibitor: mocks.getExhibitor,
  listExhibitors: mocks.listExhibitors,
}));
vi.mock('@/lib/exhibitor-access', () => {
  class ExhibitorAccessError extends Error {
    readonly status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.name = 'ExhibitorAccessError';
      this.status = status;
    }
  }
  return {
    ExhibitorAccessError,
    registerExhibitor: mocks.registerExhibitor,
    updateExhibitorProfile: mocks.updateExhibitorProfile,
    deleteExhibitor: mocks.deleteExhibitor,
  };
});
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { DELETE, GET, PATCH } from './route';
import { ExhibitorAccessError } from '@/lib/exhibitor-access';

const EVENT_ID = 'event-1';
const EXHIBITOR_ID = 'shop-1';
const params = {
  params: Promise.resolve({ eventId: EVENT_ID, exhibitorId: EXHIBITOR_ID }),
};

function exhibitor(partial: Record<string, unknown> = {}) {
  return {
    id: EXHIBITOR_ID,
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
      finalizedAt: null,
      ...partial,
    },
  });
}

function request(method: string, body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/exhibitors/${EXHIBITOR_ID}`,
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
  mocks.getExhibitor.mockResolvedValue(exhibitor());
  mocks.listExhibitors.mockResolvedValue([exhibitor({ name: '新しい店名' })]);
  mocks.updateExhibitorProfile.mockResolvedValue(undefined);
  mocks.deleteExhibitor.mockResolvedValue(undefined);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET exhibitors/[exhibitorId]', () => {
  it('AI向けの出店者情報を返し、アクセスコード自体は出さない', async () => {
    const res = await GET(request('GET'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.exhibitor).toMatchObject({
      id: EXHIBITOR_ID,
      name: 'たこ焼き八福',
      email: 'shop@example.com',
      hasAccessCode: true,
    });
    expect(body.exhibitor).not.toHaveProperty('accessCode');
    expect(body.exhibitor).not.toHaveProperty('chatComment');
  });

  it('出店者が無ければ404', async () => {
    mocks.getExhibitor.mockResolvedValue(null);
    const res = await GET(request('GET'), params);
    expect(res.status).toBe(404);
  });
});

describe('PATCH exhibitors/[exhibitorId]', () => {
  it('nameだけの変更ではemailを現在値で補って更新する', async () => {
    const res = await PATCH(request('PATCH', { name: '新しい店名' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.exhibitor.name).toBe('新しい店名');
    expect(mocks.updateExhibitorProfile).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
      name: '新しい店名',
      email: 'shop@example.com',
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'update', target: 'exhibitors' }),
    );
  });

  it('パスワード再発行系の項目は400で止める', async () => {
    for (const body of [
      { password: 'new-pass' },
      { accessCode: '123456' },
      { reissuePassword: true },
    ]) {
      const res = await PATCH(request('PATCH', body), params);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain('管理画面');
    }
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
  });

  it('変更項目が無ければ400', async () => {
    const res = await PATCH(request('PATCH', {}), params);
    expect(res.status).toBe(400);
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
  });

  it('メール競合など既存ガードの409をそのまま返す', async () => {
    mocks.updateExhibitorProfile.mockRejectedValue(
      new ExhibitorAccessError('同じメールアドレスの出店者がいます', 409),
    );
    const res = await PATCH(
      request('PATCH', { email: 'other@example.com' }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('同じメールアドレス');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await PATCH(request('PATCH', { name: 'x' }), params);
    expect(res.status).toBe(409);
    expect(mocks.getExhibitor).not.toHaveBeenCalled();
  });
});

describe('DELETE exhibitors/[exhibitorId]', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(401);
    expect(mocks.deleteExhibitor).not.toHaveBeenCalled();
  });

  it('確認なしでは409で止まり、削除しない', async () => {
    const res = await DELETE(request('DELETE', {}), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingExhibitor).toMatchObject({
      id: EXHIBITOR_ID,
      name: 'たこ焼き八福',
    });
    expect(body.summary).toContain('たこ焼き八福');
    expect(mocks.deleteExhibitor).not.toHaveBeenCalled();
  });

  it('確認済みなら削除し、履歴に残す', async () => {
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mocks.deleteExhibitor).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete', target: 'exhibitors' }),
    );
  });

  it('履歴がある出店者は既存ガードの409を返す', async () => {
    mocks.deleteExhibitor.mockRejectedValue(
      new ExhibitorAccessError('クーポンがあるため削除できません', 409),
    );
    const res = await DELETE(request('DELETE', { confirmed: true }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain('クーポン');
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });
});
