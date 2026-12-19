// app/api/ai/v1/events/[eventId]/channels/route.test.ts
// AI編集: 配信チャンネルの取得・作成・並び替え（FES固有）
// - 作成と名前変更・並び替えは確認なしでできる
// - 削除を含む PUT は確認必須（409＋削除対象）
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

import { GET, POST, PUT } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

const CHANNELS = [
  { id: 'ch1', name: 'ステージ' },
  { id: 'ch2', name: 'フード' },
];

function guardOk(channels = CHANNELS) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: { id: EVENT_ID, ownerUid: 'owner-1', finalizedAt: null, channels },
  });
}

function jsonRequest(method: string, body?: unknown) {
  return new Request(`http://localhost/api/ai/v1/events/${EVENT_ID}/channels`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.getEvent.mockResolvedValue({ channels: CHANNELS });
  mocks.updateEvent.mockResolvedValue(undefined);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET channels', () => {
  it('チャンネル一覧を返す', async () => {
    const res = await GET(jsonRequest('GET'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.channels).toEqual(CHANNELS);
  });
});

describe('POST channels', () => {
  it('名前が無ければ400', async () => {
    const res = await POST(jsonRequest('POST', {}), params);
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('確認なしで作成でき、履歴に残す', async () => {
    mocks.getEvent.mockResolvedValue({
      channels: [...CHANNELS, { id: 'ch3', name: 'キッズ' }],
    });
    const res = await POST(jsonRequest('POST', { name: 'キッズ' }), params);
    expect(res.status).toBe(201);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      channels: [...CHANNELS, { id: '', name: 'キッズ' }],
    });
    const body = await res.json();
    expect(body.channel).toEqual({ id: 'ch3', name: 'キッズ' });
    expect(body.summary).toContain('キッズ');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'create' }),
    );
  });
});

describe('PUT channels', () => {
  it('並び替えと名前変更は確認なしでできる', async () => {
    const next = [
      { id: 'ch2', name: 'フードエリア' },
      { id: 'ch1', name: 'ステージ' },
    ];
    mocks.getEvent.mockResolvedValue({ channels: next });
    const res = await PUT(jsonRequest('PUT', { channels: next }), params);
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, { channels: next });
  });

  it('削除を含む変更は確認なしでは409で止まり、保存しない', async () => {
    const res = await PUT(
      jsonRequest('PUT', { channels: [{ id: 'ch1', name: 'ステージ' }] }),
      params,
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.removedChannels).toEqual([{ id: 'ch2', name: 'フード' }]);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('確認済みなら削除を含む変更を保存する', async () => {
    const next = [{ id: 'ch1', name: 'ステージ' }];
    mocks.getEvent.mockResolvedValue({ channels: next });
    const res = await PUT(
      jsonRequest('PUT', { channels: next, confirmed: true }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, { channels: next });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete' }),
    );
  });

  it('channels が配列でなければ400', async () => {
    const res = await PUT(jsonRequest('PUT', {}), params);
    expect(res.status).toBe(400);
  });
});
