// app/api/ai/v1/events/[eventId]/images/route.test.ts
// AI編集: 画像アップロード API
// - 保存先はキーで認証したイベントの ai-uploads だけ
// - 検証はチャット画像と同じ規則（jpg/png/webp・5MB）
// - 終了処理済みイベントは409、アップロードは編集履歴に残す
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAiEditKey: vi.fn(),
  recordAiEditLog: vi.fn(),
  save: vi.fn(),
  makePublic: vi.fn(),
  file: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireAiEditKey: mocks.requireAiEditKey,
}));
vi.mock('@/lib/event-ai-edit', () => ({
  recordAiEditLog: mocks.recordAiEditLog,
}));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({ name: 'test-bucket', file: mocks.file }),
  }),
}));

import { POST } from './route';

const EVENT_ID = 'event-1';
const params = { params: Promise.resolve({ eventId: EVENT_ID }) };

function guardOk(partial: Record<string, unknown> = {}) {
  mocks.requireAiEditKey.mockResolvedValue({
    keyId: 'key-1',
    keyLabel: 'テストキー',
    event: {
      id: EVENT_ID,
      ownerUid: 'owner-1',
      finalizedAt: null,
      ...partial,
    },
  });
}

function imageRequest(file: File | null) {
  const form = new FormData();
  if (file) form.append('file', file);
  return new Request(
    `http://localhost/api/ai/v1/events/${EVENT_ID}/images`,
    {
      method: 'POST',
      headers: { 'X-AI-Key': 'dummy' },
      body: form,
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  guardOk();
  mocks.save.mockResolvedValue(undefined);
  mocks.makePublic.mockResolvedValue(undefined);
  mocks.file.mockReturnValue({ save: mocks.save, makePublic: mocks.makePublic });
  mocks.recordAiEditLog.mockResolvedValue(undefined);
});

describe('POST images', () => {
  it('ガードで弾かれたらそのまま返し、保存しない', async () => {
    mocks.requireAiEditKey.mockResolvedValue({
      error: NextResponse.json({ error: 'AIキーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(
      imageRequest(new File(['x'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(401);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('pngを対象イベントのai-uploadsへ保存し、URLと履歴を残す', async () => {
    const res = await POST(
      imageRequest(new File(['png-bytes'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.storagePath).toMatch(/^events\/event-1\/ai-uploads\/.+\.png$/);
    expect(body.url).toBe(
      `https://storage.googleapis.com/test-bucket/${body.storagePath}`,
    );
    expect(body.summary).toContain('appIconUrl');
    expect(mocks.file).toHaveBeenCalledWith(body.storagePath);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.any(Buffer),
      { metadata: { contentType: 'image/png' } },
    );
    expect(mocks.makePublic).toHaveBeenCalled();
    expect(mocks.recordAiEditLog).toHaveBeenCalledWith(
      EVENT_ID,
      expect.objectContaining({
        action: 'upload',
        target: `images/${body.storagePath}`,
      }),
    );
  });

  it('対応していない形式と5MB超過は400', async () => {
    const gifRes = await POST(
      imageRequest(new File(['x'], 'a.gif', { type: 'image/gif' })),
      params,
    );
    expect(gifRes.status).toBe(400);

    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.jpg', {
      type: 'image/jpeg',
    });
    const bigRes = await POST(imageRequest(big), params);
    expect(bigRes.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('fileが無ければ400', async () => {
    const res = await POST(imageRequest(null), params);
    expect(res.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('終了処理済みイベントは409で、保存しない', async () => {
    guardOk({ finalizedAt: '2027-01-03T00:00:00.000Z' });
    const res = await POST(
      imageRequest(new File(['x'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(409);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('Storage保存失敗は500で、履歴に成功として残さない', async () => {
    mocks.save.mockRejectedValue(new Error('storage down'));
    const res = await POST(
      imageRequest(new File(['x'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(500);
    expect(mocks.recordAiEditLog).not.toHaveBeenCalled();
  });
});
