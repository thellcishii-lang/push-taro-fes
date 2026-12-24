// app/api/ai/v1/me/route.test.ts
// 自分専用キーの発見入口: ガードを通った本人だけが所属と scope を
// 受け取る。他社・イベント設定は出さない。
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));

import { GET } from './route';

const exhibitor = {
  id: 'exhibitor-1',
  name: '株式会社アルファ',
  email: 'a@example.com',
  hasAccessCode: true,
  lang: 'ja',
  billingSuspended: false,
  chatComment: '',
  chatIconUrl: null,
  chatActive: false,
};

function request() {
  return new Request('http://localhost/api/ai/v1/me', {
    headers: { 'X-AI-Key': 'pte_event-1.key12345.secret-secret-secret' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireExhibitorAiKey.mockResolvedValue({
    keyId: 'key12345',
    keyLabel: 'テスト',
    eventId: 'event-1',
    event: { id: 'event-1', name: 'テスト展示会' },
    exhibitor,
  });
});

describe('GET /api/ai/v1/me', () => {
  it('ガードで弾かれたらそのまま返す（401）', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが正しくありません' }, { status: 401 }),
    });
    const res = await GET(request());
    expect(res.status).toBe(401);
  });

  it('所属と scope だけを返す（メール等の管理項目は出さない）', async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.event).toEqual({ id: 'event-1', name: 'テスト展示会' });
    expect(body.exhibitor).toEqual({ id: 'exhibitor-1', name: '株式会社アルファ' });
    expect(body.scope).toEqual(['profile', 'coupons', 'images']);
    // 現状まとめ（summary / setup / next）も返る
    expect(body.summary).toContain('株式会社アルファ');
    expect(body.summary).toContain('主写真: 未設定');
    expect(body.setup.pageStyle).toBe('standard');
    expect(body.setup.hasImage).toBe(false);
    expect(body.setup.lpMissing).toContain('キャッチコピー');
    expect(body.next.label).toContain('必須項目');
    // メール等の管理項目は出さない
    expect(JSON.stringify(body)).not.toContain('a@example.com');
  });
});
