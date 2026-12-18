// app/api/ai/v1/me/images/route.test.ts
// 自分専用キーの画像アップロード:
// - 検証はチャット画像と同じ規則（jpg/png/webp・5MB）
// - 保存先はキーのイベントの ai-uploads（自分のイベントだけ）
// - 返した URL は URL 参照で使う前提
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
  recordExhibitorAiLog: vi.fn(),
  save: vi.fn(),
  makePublic: vi.fn(),
  file: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));
vi.mock('@/lib/exhibitor-ai-log', () => ({
  recordExhibitorAiLog: mocks.recordExhibitorAiLog,
}));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({ name: 'test-bucket', file: mocks.file }),
  }),
}));

import { POST } from './route';

const exhibitor = {
  id: 'exhibitor-1',
  name: '株式会社アルファ',
  email: 'a@example.com',
  hasAccessCode: true,
  lang: 'ja' as const,
  billingSuspended: false,
  chatComment: '',
  chatIconUrl: null,
  chatActive: false,
};

function imageRequest(file: File | null) {
  const form = new FormData();
  if (file) form.append('file', file);
  return new Request('http://localhost/api/ai/v1/me/images', {
    method: 'POST',
    headers: { 'X-AI-Key': 'dummy' },
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireExhibitorAiKey.mockResolvedValue({
    keyId: 'key12345',
    keyLabel: 'テスト',
    eventId: 'event-1',
    event: { id: 'event-1', name: 'テスト展示会' },
    exhibitor: { ...exhibitor },
  });
  mocks.save.mockResolvedValue(undefined);
  mocks.makePublic.mockResolvedValue(undefined);
  mocks.file.mockReturnValue({ save: mocks.save, makePublic: mocks.makePublic });
  mocks.recordExhibitorAiLog.mockResolvedValue(undefined);
});

describe('POST /api/ai/v1/me/images', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが正しくありません' }, { status: 401 }),
    });
    const res = await POST(
      imageRequest(new File(['x'], 'a.png', { type: 'image/png' })),
    );
    expect(res.status).toBe(401);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('png を自分のイベントの ai-uploads に保存して URL を返す', async () => {
    const res = await POST(
      imageRequest(new File(['png-bytes'], 'a.png', { type: 'image/png' })),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.storagePath).toMatch(/^events\/event-1\/ai-uploads\/.+\.png$/);
    expect(body.url).toBe(
      `https://storage.googleapis.com/test-bucket/${body.storagePath}`,
    );
    expect(mocks.file).toHaveBeenCalledWith(body.storagePath);
    expect(mocks.save).toHaveBeenCalled();
    expect(mocks.makePublic).toHaveBeenCalled();
  });

  it('対応していない形式は 400', async () => {
    const res = await POST(
      imageRequest(new File(['x'], 'a.gif', { type: 'image/gif' })),
    );
    expect(res.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('5MB 超過は 400', async () => {
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.jpg', {
      type: 'image/jpeg',
    });
    const res = await POST(imageRequest(big));
    expect(res.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('file が無ければ 400', async () => {
    const res = await POST(imageRequest(null));
    expect(res.status).toBe(400);
  });
});
