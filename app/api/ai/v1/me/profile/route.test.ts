// app/api/ai/v1/me/profile/route.test.ts
// 自分専用キーのプロフィール:
// - 変更できるのは chatComment / chatIconUrl / lang だけ
// - 主催者管理の項目（name・email・billingSuspended・chatActive）は 400
// - 検証は出店者画面と同じ純粋関数を通す（ひとこと60文字・https）
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireExhibitorAiKey: vi.fn(),
  updateExhibitorChatProfile: vi.fn(),
  updateExhibitorLanguage: vi.fn(),
  updateExhibitorLpPage: vi.fn(),
  recordExhibitorAiLog: vi.fn(),
}));

vi.mock('@/lib/event-auth', () => ({
  requireExhibitorAiKey: mocks.requireExhibitorAiKey,
}));
vi.mock('@/lib/event-coupon', () => ({
  updateExhibitorChatProfile: mocks.updateExhibitorChatProfile,
  updateExhibitorLanguage: mocks.updateExhibitorLanguage,
  updateExhibitorLpPage: mocks.updateExhibitorLpPage,
}));
vi.mock('@/lib/exhibitor-ai-log', () => ({
  recordExhibitorAiLog: mocks.recordExhibitorAiLog,
}));

import { GET, PATCH } from './route';

const exhibitor = {
  id: 'exhibitor-1',
  name: '株式会社アルファ',
  email: 'a@example.com',
  hasAccessCode: true,
  lang: 'ja' as const,
  billingSuspended: false,
  chatComment: '本日も営業中',
  chatIconUrl: null,
  chatActive: false,
  imageUrl: null,
  lpPage: null,
  pageStyle: 'standard' as const,
};

function patchRequest(body: unknown) {
  return new Request('http://localhost/api/ai/v1/me/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-AI-Key': 'dummy' },
    body: JSON.stringify(body),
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
  mocks.updateExhibitorChatProfile.mockResolvedValue(undefined);
  mocks.updateExhibitorLanguage.mockResolvedValue(undefined);
  mocks.updateExhibitorLpPage.mockResolvedValue(undefined);
  mocks.recordExhibitorAiLog.mockResolvedValue(undefined);
});

describe('GET /api/ai/v1/me/profile', () => {
  it('自分のプロフィールと読み取り専用の状態を返す', async () => {
    const res = await GET(new Request('http://localhost/api/ai/v1/me/profile'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toMatchObject({
      id: 'exhibitor-1',
      name: '株式会社アルファ',
      chatComment: '本日も営業中',
      billingSuspended: false,
    });
    expect(body.profile.email).toBeUndefined();
  });
});

describe('PATCH /api/ai/v1/me/profile', () => {
  it('ガードで弾かれたらそのまま返す', async () => {
    mocks.requireExhibitorAiKey.mockResolvedValue({
      error: NextResponse.json({ error: 'キーが正しくありません' }, { status: 401 }),
    });
    const res = await PATCH(patchRequest({ chatComment: 'x' }));
    expect(res.status).toBe(401);
    expect(mocks.updateExhibitorChatProfile).not.toHaveBeenCalled();
  });

  it('chatComment と chatIconUrl を保存し、変更後の値を返す', async () => {
    const res = await PATCH(
      patchRequest({
        chatComment: '新鮮な魚が入りました',
        chatIconUrl: 'https://example.com/icon.png',
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.updateExhibitorChatProfile).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      {
        chatComment: '新鮮な魚が入りました',
        chatIconUrl: 'https://example.com/icon.png',
      },
    );
    const body = await res.json();
    expect(body.profile.chatComment).toBe('新鮮な魚が入りました');
    expect(mocks.recordExhibitorAiLog).toHaveBeenCalled();
  });

  it('主催者管理の項目は 400 で断り、保存しない', async () => {
    for (const field of ['name', 'email', 'billingSuspended', 'chatActive']) {
      const res = await PATCH(patchRequest({ [field]: 'x' }));
      expect(res.status).toBe(400);
    }
    expect(mocks.updateExhibitorChatProfile).not.toHaveBeenCalled();
    expect(mocks.updateExhibitorLanguage).not.toHaveBeenCalled();
  });

  it('変更項目が無ければ 400', async () => {
    const res = await PATCH(patchRequest({}));
    expect(res.status).toBe(400);
  });

  it('ひとことの長さ超過は 400', async () => {
    const res = await PATCH(patchRequest({ chatComment: 'あ'.repeat(61) }));
    expect(res.status).toBe(400);
    expect(mocks.updateExhibitorChatProfile).not.toHaveBeenCalled();
  });

  it('アイコンの http URL は 400、空文字は外す（null）', async () => {
    const bad = await PATCH(
      patchRequest({ chatIconUrl: 'http://example.com/icon.png' }),
    );
    expect(bad.status).toBe(400);
    const cleared = await PATCH(patchRequest({ chatIconUrl: '' }));
    expect(cleared.status).toBe(200);
    expect(mocks.updateExhibitorChatProfile).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      { chatComment: undefined, chatIconUrl: null },
    );
  });

  it('対応していない言語は 400、対応言語は保存する', async () => {
    const bad = await PATCH(patchRequest({ lang: 'fr' }));
    expect(bad.status).toBe(400);
    const ok = await PATCH(patchRequest({ lang: 'en' }));
    expect(ok.status).toBe(200);
    expect(mocks.updateExhibitorLanguage).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      'en',
    );
  });

  it('LPスロットを保存し、変更後の値を返す', async () => {
    const res = await PATCH(
      patchRequest({
        imageUrl: 'https://example.com/main.jpg',
        pageStyle: 'lp',
        lpPage: {
          catchCopy: '焼きたてを、ステージの合間に',
          shop: {
            menuItems: [{ name: '焼きそば', price: 800, couponPrice: 600 }],
            shopInfo: { hours: '10:00-20:00', location: 'フードエリア A-3' },
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.updateExhibitorLpPage).toHaveBeenCalledWith(
      'event-1',
      'exhibitor-1',
      expect.objectContaining({
        imageUrl: 'https://example.com/main.jpg',
        pageStyle: 'lp',
      }),
    );
    const body = await res.json();
    expect(body.profile.pageStyle).toBe('lp');
    expect(body.profile.lpPage.catchCopy).toBe('焼きたてを、ステージの合間に');
  });

  it("必須不足で 'lp' 化すると 400 と lpMissing が返り、保存しない", async () => {
    const res = await PATCH(patchRequest({ pageStyle: 'lp' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.lpMissing).toContain('キャッチコピー');
    expect(mocks.updateExhibitorLpPage).not.toHaveBeenCalled();
  });

  it('主写真の http URL は 400', async () => {
    const res = await PATCH(
      patchRequest({ imageUrl: 'http://example.com/main.jpg' }),
    );
    expect(res.status).toBe(400);
    expect(mocks.updateExhibitorLpPage).not.toHaveBeenCalled();
  });
});
