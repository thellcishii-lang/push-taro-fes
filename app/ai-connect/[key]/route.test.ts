// app/ai-connect/[key]/route.test.ts
// AI連携URL（/ai-connect/{token}、DX-taro形）:
// - 本文の頭に「接続できています」と現在の状態が入り、続いて
//   ガイドURL・ベースURL（連携URL自体）・ヘッダー形式の代替が出る
// - 本文表示猶予（最初に開いてから30分）を過ぎたらキー入り本文は
//   出ず、接続案内（現在の状態・ベースURL・最初の一手）だけ返る
// - 内部ホスト（0.0.0.0:8080）で開かれても本文URLは公開 origin
// - 無効・未開封のまま24時間経過・失効済みは理由を区別しない404
// - HEAD・プリフェッチでは404にせず、開いた時刻も記録しない
// - noindex / no-store 等のヘッダが付く
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openAiConnectToken: vi.fn(),
}));

vi.mock('@/lib/ai-connect-token', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/ai-connect-token')>();
  return {
    ...original,
    openAiConnectToken: mocks.openAiConnectToken,
  };
});

import { GET, HEAD } from './route';
import { APP_ORIGIN } from '@/lib/app-origin';

const ORGANIZER_TOKEN = Buffer.from(
  JSON.stringify(['a', 'event-1', 'key12345', 'token12345', 'a'.repeat(43)]),
  'utf8',
).toString('base64url');
const EXHIBITOR_TOKEN = Buffer.from(
  JSON.stringify(['e', 'event-1', 'key12345', 'token12345', 'b'.repeat(43)]),
  'utf8',
).toString('base64url');
const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

function requestFor(
  token: string,
  headers?: Record<string, string>,
  origin = 'https://example.com',
) {
  return new Request(`${origin}/ai-connect/${token}`, { headers });
}

function paramsFor(token: string) {
  return { params: Promise.resolve({ key: token }) };
}

function openedOrganizer(bodyVisible = true) {
  return {
    kind: 'organizer',
    eventId: 'event-1',
    keyId: 'key12345',
    exhibitorId: null,
    key: ORGANIZER_KEY,
    openedAt: new Date(),
    bodyVisible,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  mocks.openAiConnectToken.mockReset();
  mocks.openAiConnectToken.mockResolvedValue(null);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/setup-status')) {
      return new Response(
        JSON.stringify({
          event: { name: '夏フェス', status: 'draft' },
          summary: 'セットアップは 2/6 項目（必須）まで進んでいます。',
          next: { label: 'タイムテーブル' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (String(url).endsWith('/api/ai/v1/me')) {
      return new Response(
        JSON.stringify({
          event: { name: '夏フェス' },
          exhibitor: { name: 'たこ焼き八福' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /ai-connect/[key]', () => {
  it('本文表示猶予内の主催者ではDX形の本文が返る', async () => {
    mocks.openAiConnectToken.mockResolvedValue(openedOrganizer());
    const res = await GET(
      requestFor(ORGANIZER_TOKEN),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(mocks.openAiConnectToken).toHaveBeenCalledWith(ORGANIZER_TOKEN);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // 本文の頭: 接続できていること + 現在の状態
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('現在の状態:');
    expect(body).toContain('- イベント「夏フェス」');
    expect(body).toContain('セットアップは 2/6 項目（必須）まで進んでいます。');
    expect(body).toContain('- 次に進める項目: タイムテーブル');
    // ガイドURL → ベースURL（連携URL自体）→ ヘッダー形式の代替
    const connectUrl = `https://example.com/ai-connect/${ORGANIZER_TOKEN}`;
    expect(body).toContain('- 接続ガイドのURL: https://example.com/ai-edit-guide');
    expect(body).toContain(`- APIベースURL: ${connectUrl}`);
    expect(body).toContain(`まず GET ${connectUrl}/setup-status`);
    expect(body).toContain(`${connectUrl}/summary`);
    expect(body).toContain('認証ヘッダーは不要です（URL自体が鍵です）');
    expect(body).toContain(
      `https://example.com/api/ai/v1/events/event-1 に認証ヘッダー X-AI-Key: ${ORGANIZER_KEY}`,
    );
    expect(body).toContain('最初に開いてから30分以内なら何度でも開けます');
    expect(body).toContain('はじめの進め方（ガイド付きセットアップ）');
    // ガイド全文は載らない
    expect(body).not.toContain('# Push-taro FES「AI編集」接続ガイド');
    // 現在の状態の内部取得はキー付きで setup-status を叩く
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect((init.headers as Record<string, string>)['x-ai-key']).toBe(
      ORGANIZER_KEY,
    );
  });

  it('内部ホストで開かれても本文のURLは公開 origin になる', async () => {
    mocks.openAiConnectToken.mockResolvedValue(openedOrganizer());
    const res = await GET(
      requestFor(ORGANIZER_TOKEN, undefined, 'https://0.0.0.0:8080'),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).not.toContain('0.0.0.0');
    expect(body).toContain(
      `- APIベースURL: ${APP_ORIGIN}/ai-connect/${ORGANIZER_TOKEN}`,
    );
    expect(body).toContain(`- 接続ガイドのURL: ${APP_ORIGIN}/ai-edit-guide`);
    // 現在の状態の内部取得はループバックへ倒す
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'http://127.0.0.1:8080/api/ai/v1/events/event-1/setup-status',
    );
  });

  it('本文表示猶予内の出店者では出店者用の本文が返る', async () => {
    mocks.openAiConnectToken.mockResolvedValue({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: EXHIBITOR_KEY,
      openedAt: new Date(),
      bodyVisible: true,
    });
    const res = await GET(
      requestFor(EXHIBITOR_TOKEN),
      paramsFor(EXHIBITOR_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('- イベント「夏フェス」');
    expect(body).toContain('- 出店者「たこ焼き八福」として接続しています');
    const connectUrl = `https://example.com/ai-connect/${EXHIBITOR_TOKEN}`;
    expect(body).toContain('- 接続ガイドのURL: https://example.com/api/ai/guide');
    expect(body).toContain(`- APIベースURL: ${connectUrl}`);
    expect(body).toContain(`まず GET ${connectUrl}/me`);
    expect(body).toContain(
      `https://example.com/api/ai/v1/me に認証ヘッダー X-AI-Key: ${EXHIBITOR_KEY}`,
    );
    expect(body).not.toContain('# 出店者の自分専用キーで接続した AI へ');
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('本文表示猶予を過ぎたらキー入り本文は出ず、接続案内だけ返る', async () => {
    mocks.openAiConnectToken.mockResolvedValue(openedOrganizer(false));
    const res = await GET(
      requestFor(ORGANIZER_TOKEN),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(body.startsWith('接続できています。')).toBe(true);
    expect(body).toContain('- イベント「夏フェス」');
    expect(body).toContain('- 次に進める項目: タイムテーブル');
    expect(body).toContain('本文表示期間（最初に開いてから30分）を過ぎたため');
    const connectUrl = `https://example.com/ai-connect/${ORGANIZER_TOKEN}`;
    expect(body).toContain(`APIベースURLはこのURLそのものです: ${connectUrl}`);
    expect(body).toContain(`まず GET ${connectUrl}/setup-status`);
    expect(body).toContain('接続ガイド: https://example.com/ai-edit-guide');
    // キーは出さない
    expect(body).not.toContain(ORGANIZER_KEY);
    expect(body).not.toContain('X-AI-Key');
  });

  it('Accept が text/html の取得者には同じ本文をHTMLで返す', async () => {
    mocks.openAiConnectToken.mockResolvedValue(openedOrganizer());
    const res = await GET(
      requestFor(ORGANIZER_TOKEN, {
        accept: 'text/html,application/xhtml+xml',
      }),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(body).toContain('<pre>接続できています。');
    expect(body).not.toContain('<title>');
  });

  it('無効・未開封のまま24時間経過・失効済みは同じ404で、情報を漏らさない', async () => {
    const res = await GET(
      requestFor(ORGANIZER_TOKEN),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('この連携URLは使えません');
    expect(body).not.toContain(ORGANIZER_TOKEN);
    expect(body).not.toContain('X-AI-Key');
    expect(body).not.toContain('/api/ai/v1/events/');
  });

  it('形から外れる値（旧形式の生キー含む）は照合せず404になる', async () => {
    for (const bad of ['a b', ORGANIZER_KEY, EXHIBITOR_KEY, 'x'.repeat(601)]) {
      const res = await GET(requestFor('bad'), paramsFor(bad));
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(bad);
    }
    expect(mocks.openAiConnectToken).not.toHaveBeenCalled();
  });

  it('照合で障害が起きても詳細やトークンを漏らさない', async () => {
    mocks.openAiConnectToken.mockRejectedValue(new Error('firestore down'));
    const res = await GET(
      requestFor(ORGANIZER_TOKEN),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();
    expect(res.status).toBe(503);
    expect(body).not.toContain(ORGANIZER_TOKEN);
    expect(body).not.toContain('firestore down');
  });
});

describe('HEAD / プリフェッチでは開封記録しない', () => {
  it('HEAD では404にせず、本文も返さず、開いた時刻も記録しない', async () => {
    const res = await HEAD();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mocks.openAiConnectToken).not.toHaveBeenCalled();
  });

  it('プリフェッチ取得では404にせず、開いた時刻も記録しない', async () => {
    mocks.openAiConnectToken.mockResolvedValue(openedOrganizer());
    const headerSets: Array<Record<string, string>> = [
      { 'sec-purpose': 'prefetch;anonymous-client-ip' },
      { purpose: 'prefetch' },
      { 'x-moz': 'prefetch' },
      { 'next-router-prefetch': '1' },
    ];
    for (const headers of headerSets) {
      const res = await GET(
        requestFor(ORGANIZER_TOKEN, headers),
        paramsFor(ORGANIZER_TOKEN),
      );
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('');
    }
    expect(mocks.openAiConnectToken).not.toHaveBeenCalled();
  });
});
