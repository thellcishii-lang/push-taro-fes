// app/api/ai/v1/events/[eventId]/timetable/[entryId]/route.test.ts
// AI編集: タイムテーブル1件の編集・削除（FES固有）
// - 編集は確認なし（通知プッシュは送らない）、削除は確認必須
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  deleteTimetableEntry: vi.fn(),
  getTimetableEntry: vi.fn(),
  updateTimetableEntry: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-timetable', () => ({
  deleteTimetableEntry: mocks.deleteTimetableEntry,
  getTimetableEntry: mocks.getTimetableEntry,
  updateTimetableEntry: mocks.updateTimetableEntry,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { DELETE, PATCH } from './route';

const EVENT_ID = 'event-1';
const ENTRY = {
  id: 'entry-1',
  date: '2026-12-20',
  stage: 'メイン',
  startTime: '10:00',
  endTime: '10:30',
  title: '開会式',
  note: '',
  changed: false,
};

function paramsFor(entryId: string) {
  return { params: Promise.resolve({ eventId: EVENT_ID, entryId }) };
}

function jsonRequest(method: string, entryId: string, body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/timetable/${entryId}`,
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
    event: { id: EVENT_ID, ownerUid: 'owner-1', finalizedAt: null },
  });
  mocks.getTimetableEntry.mockResolvedValue(ENTRY);
  mocks.updateTimetableEntry.mockResolvedValue({ ...ENTRY, startTime: '11:00' });
  mocks.deleteTimetableEntry.mockResolvedValue(true);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('PATCH timetable/{entryId}', () => {
  it('送った項目だけを変更する', async () => {
    const res = await PATCH(
      jsonRequest('PATCH', 'entry-1', { startTime: '11:00' }),
      paramsFor('entry-1'),
    );
    expect(res.status).toBe(200);
    expect(mocks.updateTimetableEntry).toHaveBeenCalledWith(
      EVENT_ID,
      'entry-1',
      { startTime: '11:00' },
    );
  });

  it('変更項目が無ければ400', async () => {
    const res = await PATCH(jsonRequest('PATCH', 'entry-1', {}), paramsFor('entry-1'));
    expect(res.status).toBe(400);
  });

  it('無い予定は404', async () => {
    mocks.updateTimetableEntry.mockResolvedValue(null);
    const res = await PATCH(
      jsonRequest('PATCH', 'nope', { title: 'x' }),
      paramsFor('nope'),
    );
    expect(res.status).toBe(404);
  });
});

describe('DELETE timetable/{entryId}', () => {
  it('確認なしでは409で止まり、削除しない', async () => {
    const res = await DELETE(jsonRequest('DELETE', 'entry-1'), paramsFor('entry-1'));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingEntry.id).toBe('entry-1');
    expect(mocks.deleteTimetableEntry).not.toHaveBeenCalled();
  });

  it('確認済みなら削除する', async () => {
    const res = await DELETE(
      jsonRequest('DELETE', 'entry-1', { confirmed: true }),
      paramsFor('entry-1'),
    );
    expect(res.status).toBe(200);
    expect(mocks.deleteTimetableEntry).toHaveBeenCalledWith(EVENT_ID, 'entry-1');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'delete' }),
    );
  });
});
