// app/api/ai/v1/events/[eventId]/channels/[channelId]/route.test.ts
// AI編集: 配信チャンネル1件の名前変更・削除（FES固有）
// - 名前変更は確認なし、削除は確認必須（409＋対象）
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getEvent: vi.fn(),
  updateEvent: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-store', () => ({
  getEvent: mocks.getEvent,
  updateEvent: mocks.updateEvent,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { DELETE, PUT } from './route';

const EVENT_ID = 'event-1';
const CHANNELS = [
  { id: 'ch1', name: 'ステージ' },
  { id: 'ch2', name: 'フード' },
];

function paramsFor(channelId: string) {
  return { params: Promise.resolve({ eventId: EVENT_ID, channelId }) };
}

function jsonRequest(method: string, channelId: string, body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/channels/${channelId}`,
    {
      method,
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      ownerUid: 'owner-1',
      finalizedAt: null,
      channels: CHANNELS,
    },
  });
  mocks.getEvent.mockResolvedValue({ channels: CHANNELS });
  mocks.updateEvent.mockResolvedValue(undefined);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('PUT channels/{channelId}', () => {
  it('名前変更は確認なしでできる（id は保つ）', async () => {
    const res = await PUT(
      jsonRequest('PUT', 'ch2', { name: 'フードエリア' }),
      paramsFor('ch2'),
    );
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      channels: [
        { id: 'ch1', name: 'ステージ' },
        { id: 'ch2', name: 'フードエリア' },
      ],
    });
  });

  it('無いチャンネルは404', async () => {
    const res = await PUT(
      jsonRequest('PUT', 'nope', { name: 'x' }),
      paramsFor('nope'),
    );
    expect(res.status).toBe(404);
  });
});

describe('DELETE channels/{channelId}', () => {
  it('確認なしでは409で止まり、保存しない', async () => {
    const res = await DELETE(jsonRequest('DELETE', 'ch2'), paramsFor('ch2'));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingChannel).toEqual({ id: 'ch2', name: 'フード' });
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('確認済みなら削除する', async () => {
    const res = await DELETE(
      jsonRequest('DELETE', 'ch2', { confirmed: true }),
      paramsFor('ch2'),
    );
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      channels: [{ id: 'ch1', name: 'ステージ' }],
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete' }),
    );
  });
});
