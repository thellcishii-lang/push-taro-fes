// app/api/events/[eventId]/exhibitors/[exhibitorId]/route.test.ts
// 主催者向けの出店者 編集（PATCH）・削除（DELETE）が、所有者ガードを通し、
// lib の結果（成功・409 等）をそのまま返すことを検証する。
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  updateExhibitorProfile: vi.fn(),
  deleteExhibitor: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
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
    });
    expect(mocks.updateExhibitorProfile).toHaveBeenCalledWith({
      eventId: EVENT_ID,
      exhibitorId: EXHIBITOR_ID,
      name: '新しい名前',
      email: 'new@example.com',
    });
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
