// app/api/events/[eventId]/app-icon/route.test.ts
// ホーム画面アイコンのアップロード:
// - 主催者本人の認証が前提（ガードの結果をそのまま返す）
// - 検証は jpg/png/webp・5MB（lib/event.ts の validateAppIconImage）
// - 保存先はそのイベントの app-icons、返した URL は appIconUrl に
//   保存して使う前提
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventOwner: vi.fn(),
  save: vi.fn(),
  makePublic: vi.fn(),
  file: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireEventOwner: mocks.requireEventOwner,
}));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({ name: 'test-bucket', file: mocks.file }),
  }),
}));

import { POST } from './route';

const params = { params: Promise.resolve({ eventId: 'event-1' }) };

function imageRequest(file: File | null) {
  const form = new FormData();
  if (file) form.append('file', file);
  return new Request('http://localhost/api/events/event-1/app-icon', {
    method: 'POST',
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventOwner.mockResolvedValue({
    uid: 'owner-1',
    event: { id: 'event-1', name: 'テストフェス' },
  });
  mocks.save.mockResolvedValue(undefined);
  mocks.makePublic.mockResolvedValue(undefined);
  mocks.file.mockReturnValue({ save: mocks.save, makePublic: mocks.makePublic });
});

describe('POST /api/events/[eventId]/app-icon', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireEventOwner.mockResolvedValue({
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    });
    const res = await POST(
      imageRequest(new File(['x'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(401);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('png をそのイベントの app-icons に保存して URL を返す', async () => {
    const res = await POST(
      imageRequest(new File(['png-bytes'], 'a.png', { type: 'image/png' })),
      params,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.storagePath).toMatch(/^events\/event-1\/app-icons\/.+\.png$/);
    expect(body.url).toBe(
      `https://storage.googleapis.com/test-bucket/${body.storagePath}`,
    );
    expect(mocks.file).toHaveBeenCalledWith(body.storagePath);
    expect(mocks.makePublic).toHaveBeenCalled();
  });

  it('対応していない形式は 400', async () => {
    const res = await POST(
      imageRequest(new File(['x'], 'a.gif', { type: 'image/gif' })),
      params,
    );
    expect(res.status).toBe(400);
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('file が無ければ 400', async () => {
    const res = await POST(imageRequest(null), params);
    expect(res.status).toBe(400);
  });
});
