// app/api/ai/v1/events/[eventId]/chat-settings/route.test.ts
// AI編集: チャット設定 API
// - PUT は現在値への部分マージ（変えた項目だけ変わる）
// - 有料（shopMode=paid）は課金オプション契約が無ければ
//   billing_option_required で止まる
// - 終了処理済みイベントは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  updateEvent: vi.fn(),
  findOrganizerByOwnerUid: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-store', () => ({
  updateEvent: mocks.updateEvent,
}));
vi.mock('@/lib/organizers', () => ({
  findOrganizerByOwnerUid: mocks.findOrganizerByOwnerUid,
}));
vi.mock('@/lib/event-ai-edit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-ai-edit')>();
  return { ...actual, recordAiEditLog: mocks.recordAiEditLog };
});

import { GET, PUT } from './route';
import {
  emptyEventChatSettings,
  type EventChatSettings,
} from '@/lib/event-chat-settings';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function currentChat(partial: Partial<EventChatSettings> = {}) {
  return {
    ...emptyEventChatSettings(),
    enabled: true,
    displayApp: true,
    inquiryEnabled: true,
    organizerComment: '旧ひとこと',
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
      chat: currentChat(),
      ...partial,
    },
  });
}

function putRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/chat-settings`,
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
  mocks.recordAiEditLog.mockResolvedValue(undefined);
  mocks.findOrganizerByOwnerUid.mockResolvedValue({
    billingOptionEnabled: false,
  });
});

describe('GET chat-settings', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
  });

  it('現在値と課金オプション契約有無を返す', async () => {
    mocks.findOrganizerByOwnerUid.mockResolvedValue({
      billingOptionEnabled: true,
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.chat.enabled).toBe(true);
    expect(body.billingOptionEnabled).toBe(true);
  });
});

describe('PUT chat-settings', () => {
  it('部分マージで変えた項目だけを変更し、他は現在値を保つ', async () => {
    const res = await PUT(
      putRequest({
        chat: { aiAutoReply: true, organizerComment: '新しいひとこと' },
      }),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.chat.enabled).toBe(true);
    expect(body.chat.displayApp).toBe(true);
    expect(body.chat.inquiryEnabled).toBe(true);
    expect(body.chat.aiAutoReply).toBe(true);
    expect(body.chat.organizerComment).toBe('新しいひとこと');
    expect(body.changes).toContain('AI自動返信をオンにしました');
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      chat: expect.objectContaining({
        enabled: true,
        inquiryEnabled: true,
        aiAutoReply: true,
        organizerComment: '新しいひとこと',
      }),
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ target: 'chat-settings' }),
    );
  });

  it('有料化は課金オプション契約が無ければ止まる', async () => {
    const res = await PUT(
      putRequest({ chat: { shopMode: 'paid', shopChatPrice: 3000 } }),
      params,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('billing_option_required');
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('有料化は課金オプション契約があれば保存できる', async () => {
    mocks.findOrganizerByOwnerUid.mockResolvedValue({
      billingOptionEnabled: true,
    });
    const res = await PUT(
      putRequest({ chat: { shopMode: 'paid', shopChatPrice: 3000 } }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      chat: expect.objectContaining({
        shopMode: 'paid',
        shopChatPrice: 3000,
      }),
    });
  });

  it('chat が無ければ400', async () => {
    const res = await PUT(putRequest({}), params);
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('不正な有料設定（金額なし）は400', async () => {
    const res = await PUT(putRequest({ chat: { shopMode: 'paid' } }), params);
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await PUT(putRequest({ chat: { enabled: false } }), params);
    expect(res.status).toBe(409);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });
});
