// app/api/ai/v1/events/[eventId]/timetable/[entryId]/notify/route.test.ts
// AI編集: タイムテーブルの変更通知プッシュ（FES固有）
// - 明示的に頼まれたときだけ送る。確認必須（409＋文面）
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  getTimetableEntry: vi.fn(),
  timetableChangeNotice: vi.fn(),
  createCampaignRecord: vi.fn(),
  executeCampaign: vi.fn(),
  getCampaign: vi.fn(),
  jstDateTimeString: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-timetable', () => ({
  getTimetableEntry: mocks.getTimetableEntry,
  timetableChangeNotice: mocks.timetableChangeNotice,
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
const ENTRY = {
  id: 'entry-1',
  date: '2026-12-20',
  stage: 'メイン',
  startTime: '11:00',
  endTime: '11:30',
  title: '開会式',
  note: '',
  changed: true,
};
const NOTICE = { title: '予定が変更されました', body: '開会式は11:00からです' };

function paramsFor(entryId: string) {
  return { params: Promise.resolve({ eventId: EVENT_ID, entryId }) };
}

function jsonRequest(entryId: string, body?: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/timetable/${entryId}/notify`,
    {
      method: 'POST',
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
  mocks.timetableChangeNotice.mockReturnValue(NOTICE);
  mocks.jstDateTimeString.mockReturnValue('2026-12-20T09:00');
  mocks.createCampaignRecord.mockResolvedValue({ id: 'campaign-1' });
  mocks.executeCampaign.mockResolvedValue({ sent: true, sentCount: 10 });
  mocks.getCampaign.mockResolvedValue({ id: 'campaign-1', status: 'sent' });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('POST timetable/{entryId}/notify', () => {
  it('確認なしでは409で文面を返し、配信レコードを作らない', async () => {
    const res = await POST(jsonRequest('entry-1'), paramsFor('entry-1'));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.confirmationRequired).toBe(true);
    expect(body.pendingNotice).toEqual(NOTICE);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });

  it('確認済みなら即時配信を作成・実行し、履歴に残す', async () => {
    const res = await POST(
      jsonRequest('entry-1', { confirmed: true }),
      paramsFor('entry-1'),
    );
    expect(res.status).toBe(201);
    expect(mocks.createCampaignRecord).toHaveBeenCalledWith(EVENT_ID, {
      title: NOTICE.title,
      body: NOTICE.body,
      kind: 'instant',
      scheduledAt: '2026-12-20T09:00',
      ownerUid: 'owner-1',
    });
    expect(mocks.executeCampaign).toHaveBeenCalledWith(EVENT_ID, 'campaign-1');
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ action: 'send' }),
    );
  });

  it('無い予定は404', async () => {
    mocks.getTimetableEntry.mockResolvedValue(null);
    const res = await POST(
      jsonRequest('nope', { confirmed: true }),
      paramsFor('nope'),
    );
    expect(res.status).toBe(404);
    expect(mocks.createCampaignRecord).not.toHaveBeenCalled();
  });
});
