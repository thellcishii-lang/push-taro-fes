// app/api/ai/v1/events/[eventId]/visitor-settings/route.test.ts
// 主催者AI向け来場者画面設定 API（E5 で AI編集キーへ移行）:
// - AI編集キーの認証が前提（ガードの結果をそのまま返す）
// - GET は表示名の設定値と帯に出る解決値（未設定はイベント名）を返す
// - PUT は表示名とアイコンの変更。省略で現在値維持、null で未設定に
//   戻す、長すぎる名前・不正なアイコンURLは 400
// - 変更は編集履歴（recordAiEditLog）に記録される
// - 終了処理済みイベントは 409
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  updateEvent: vi.fn(),
  recordAiEditLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-store', () => ({
  updateEvent: mocks.updateEvent,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));

import { GET, PUT } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      name: 'テスト展示会',
      bandDisplayName: null,
      appIconUrl: null,
      finalizedAt: null,
      ...partial,
    },
  });
}

function putRequest(body: unknown) {
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/visitor-settings`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateEvent.mockResolvedValue(undefined);
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('GET visitor-settings', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(401);
  });

  it('表示名未設定: 解決値はイベント名', async () => {
    guardOk();
    const res = await GET(new Request('http://localhost/x'), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eventName).toBe('テスト展示会');
    expect(body.bandDisplayName).toBeNull();
    expect(body.bandDisplayNameResolved).toBe('テスト展示会');
    expect(body.appIconUrl).toBeNull();
  });

  it('表示名設定済み: 解決値は表示名', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await GET(new Request('http://localhost/x'), params);
    const body = await res.json();
    expect(body.bandDisplayNameResolved).toBe('春の展示会');
  });
});

describe('PUT visitor-settings', () => {
  it('表示名を変更して変更内容を返し、履歴に記録する', async () => {
    guardOk();
    const res = await PUT(putRequest({ bandDisplayName: '春の展示会' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBe('春の展示会');
    expect(body.bandDisplayNameResolved).toBe('春の展示会');
    expect(body.changes).toEqual([
      '来場者トップの表示名を「春の展示会」に変更しました',
    ]);
    expect(body.summary).toContain('春の展示会');
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      bandDisplayName: '春の展示会',
      appIconUrl: null,
    });
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({ target: 'visitor-settings' }),
    );
  });

  it('アイコンURLを変更できる', async () => {
    guardOk();
    const res = await PUT(
      putRequest({ appIconUrl: 'https://example.com/icon.png' }),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.appIconUrl).toBe('https://example.com/icon.png');
    expect(body.changes).toEqual(['ホーム画面アイコンを変更しました']);
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      bandDisplayName: null,
      appIconUrl: 'https://example.com/icon.png',
    });
  });

  it('省略は現在値維持（書き込まない・記録しない）', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await PUT(putRequest({}), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBe('春の展示会');
    expect(body.changes).toEqual([]);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });

  it('null は未設定（イベント名表示）に戻す', async () => {
    guardOk({ bandDisplayName: '春の展示会' });
    const res = await PUT(putRequest({ bandDisplayName: null }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bandDisplayName).toBeNull();
    expect(body.bandDisplayNameResolved).toBe('テスト展示会');
    expect(mocks.updateEvent).toHaveBeenCalledWith(EVENT_ID, {
      bandDisplayName: null,
      appIconUrl: null,
    });
  });

  it('長すぎる表示名は 400', async () => {
    guardOk();
    const res = await PUT(
      putRequest({ bandDisplayName: 'あ'.repeat(61) }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('https でないアイコンURLは 400', async () => {
    guardOk();
    const res = await PUT(
      putRequest({ appIconUrl: 'http://example.com/icon.png' }),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは 409', async () => {
    guardOk({ finalizedAt: '2026-12-31T00:00:00.000Z' });
    const res = await PUT(putRequest({ bandDisplayName: 'x' }), params);
    expect(res.status).toBe(409);
    expect(mocks.updateEvent).not.toHaveBeenCalled();
  });
});
