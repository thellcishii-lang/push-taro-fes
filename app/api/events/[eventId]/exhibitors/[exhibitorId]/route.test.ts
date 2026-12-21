// app/api/events/[eventId]/exhibitors/[exhibitorId]/route.test.ts
// 主催者向けの出店者 編集（PATCH）・削除（DELETE）が、所有者ガードを通し、
// lib の結果（成功・409 等）をそのまま返すことを検証する。
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  updateExhibitorProfile: vi.fn(),
  deleteExhibitor: vi.fn(),
  getExhibitor: vi.fn(),
  updateExhibitorLpPage: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('@/lib/event-coupon', () => ({
  getExhibitor: mocks.getExhibitor,
  updateExhibitorLpPage: mocks.updateExhibitorLpPage,
}));
vi.mock('@/lib/exhibitor-access', () => ({
  ExhibitorAccessError: class ExhibitorAccessError extends Error {
    status: number;
    constructor(message: string, status = 400) {
      super(message);
      this.status = status;
    }
  },
  updateExhibitorProfile: mocks.updateExhibitorProfile,
  deleteExhibitor: mocks.deleteExhibitor,
}));

import { ExhibitorAccessError } from '@/lib/exhibitor-access';
import { DELETE, PATCH } from './route';

const EVENT_ID = 'event-1';
const EXHIBITOR_ID = 'exhibitor-1';
const PARAMS = {
  params: Promise.resolve({ eventId: EVENT_ID, exhibitorId: EXHIBITOR_ID }),
};

function patchRequest(body: unknown) {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/exhibitors/${EXHIBITOR_ID}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

function deleteRequest() {
  return new Request(
    `http://localhost/api/events/${EVENT_ID}/exhibitors/${EXHIBITOR_ID}`,
    { method: 'DELETE' },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { name: 'テストイベント', defaultLocale: 'ja' },
  });
  mocks.getExhibitor.mockResolvedValue({
    id: EXHIBITOR_ID,
    name: '新しい名前',
    email: 'new@example.com',
    imageUrl: null,
    lpPage: null,
    pageStyle: 'standard',
  });
  mocks.updateExhibitorLpPage.mockResolvedValue(undefined);
});

describe('PATCH /api/events/[eventId]/exhibitors/[exhibitorId]', () => {
  it('編集でき、更新後の出店者を返す', async () => {
    mocks.updateExhibitorProfile.mockResolvedValue({
      id: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
    const response = await PATCH(
      patchRequest({ name: '新しい名前', email: 'new@example.com' }),
      PARAMS,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.exhibitor).toEqual({
      id: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
      imageUrl: null,
      lpPage: null,
      pageStyle: 'standard',
    });
    expect(mocks.updateExhibitorProfile).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
  });

  it('LP項目だけの更新もできる', async () => {
    mocks.getExhibitor.mockResolvedValue({
      id: EXHIBITOR_ID,
      name: '屋台',
      email: 'shop@example.com',
      imageUrl: 'https://example.com/main.jpg',
      lpPage: { catchCopy: '焼きたてを、ステージの合間に' },
      pageStyle: 'lp',
    });
    const response = await PATCH(
      patchRequest({
        pageStyle: 'lp',
        imageUrl: 'https://example.com/main.jpg',
        lpPage: {
          catchCopy: '焼きたてを、ステージの合間に',
          shop: {
            menuItems: [{ name: '焼きそば', price: 800 }],
            shopInfo: { hours: '10:00-20:00', location: 'フードエリア A-3' },
          },
        },
      }),
      PARAMS,
    );
    expect(response.status).toBe(200);
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
    expect(mocks.updateExhibitorLpPage).toHaveBeenCalledWith(
      EVENT_ID,
      EXHIBITOR_ID,
      expect.objectContaining({ pageStyle: 'lp' }),
    );
    const body = await response.json();
    expect(body.exhibitor.pageStyle).toBe('lp');
  });

  it("必須不足で 'lp' 化すると 400 と lpMissing が返り、保存しない", async () => {
    const response = await PATCH(patchRequest({ pageStyle: 'lp' }), PARAMS);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.lpMissing).toContain('キャッチコピー');
    expect(mocks.updateExhibitorLpPage).not.toHaveBeenCalled();
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
  });

  it('メールの重複は lib の 409 をそのまま返す', async () => {
    mocks.updateExhibitorProfile.mockRejectedValue(
      new ExhibitorAccessError(
        'そのメールアドレスはこのイベントで既に登録されています',
        409,
      ),
    );
    const response = await PATCH(
      patchRequest({ name: '名前', email: 'dup@example.com' }),
      PARAMS,
    );
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain('既に登録されています');
  });

  it('所有者でなければ lib を呼ばずにガードのエラーを返す', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
    });
    const response = await PATCH(patchRequest({ name: '名前' }), PARAMS);
    expect(response.status).toBe(403);
    expect(mocks.updateExhibitorProfile).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/events/[eventId]/exhibitors/[exhibitorId]', () => {
  it('履歴の無い出店者を削除できる', async () => {
    mocks.deleteExhibitor.mockResolvedValue(undefined);
    const response = await DELETE(deleteRequest(), PARAMS);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(mocks.deleteExhibitor).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
    });
  });

  it('履歴がある場合は lib の 409 と理由をそのまま返す', async () => {
    mocks.deleteExhibitor.mockRejectedValue(
      new ExhibitorAccessError(
        'この出店者にはクーポンが登録されているため削除できません',
        409,
      ),
    );
    const response = await DELETE(deleteRequest(), PARAMS);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain('削除できません');
  });

  it('所有者でなければ lib を呼ばずにガードのエラーを返す', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '権限がありません' }, { status: 403 }),
    });
    const response = await DELETE(deleteRequest(), PARAMS);
    expect(response.status).toBe(403);
    expect(mocks.deleteExhibitor).not.toHaveBeenCalled();
  });
});
