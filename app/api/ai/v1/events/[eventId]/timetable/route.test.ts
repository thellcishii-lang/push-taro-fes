// app/api/ai/v1/events/[eventId]/timetable/route.test.ts
// AI編集: タイムテーブルの取得・作成（FES固有）
// - 作成で変更通知プッシュは送らない（通知は notify 窓口だけ）
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  createTimetableEntry: vi.fn(),
  listTimetableEntries: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-timetable', () => ({
  createTimetableEntry: mocks.createTimetableEntry,
  listTimetableEntries: mocks.listTimetableEntries,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { GET, POST } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function entry(partial: Record<string, unknown> = {}) {
  return {
    id: 'entry-1',
    date: '2026-12-20',
    stage: 'メイン',
    startTime: '10:00',
    endTime: '10:30',
    title: '開会式',
    note: '',
    changed: false,
    ...partial,
  };
}

function jsonRequest(method: string, body?: unknown) {
  return new Request(`http://localhost/api/ai/v1/events/${EVENT_ID}/timetable`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: { id: EVENT_ID, ownerUid: 'owner-1', finalizedAt: null },
  });
  mocks.listTimetableEntries.mockResolvedValue([entry()]);
  mocks.createTimetableEntry.mockResolvedValue(entry());
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET timetable', () => {
  it('予定一覧を返す', async () => {
    const res = await GET(jsonRequest('GET'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.entries).toHaveLength(1);
  });
});

describe('POST timetable', () => {
  it('予定を作成し、履歴に残す', async () => {
    const input = {
      date: '2026-12-20',
      stage: 'メイン',
      startTime: '10:00',
      endTime: '10:30',
      title: '開会式',
      note: '',
    };
    const res = await POST(jsonRequest('POST', input), params);
    expect(res.status).toBe(201);
    expect(mocks.createTimetableEntry).toHaveBeenCalledWith(EVENT_ID, input);
    const body = await res.json();
    expect(body.summary).toContain('開会式');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'create' }),
    );
  });

  it('検証エラーは400で理由を返す', async () => {
    mocks.createTimetableEntry.mockRejectedValue(
      new Error('終了時刻は開始時刻より後にしてください'),
    );
    const res = await POST(jsonRequest('POST', { title: 'x' }), params);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('終了時刻');
  });
});
