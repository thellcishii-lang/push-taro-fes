// app/ai-connect/[key]/route.test.ts
// AI連携URL（/ai-connect/{token}、1回限り・24時間期限）:
// - 有効な主催者トークンでは、説明・ベースURL・キーが入ったページが返る
// - 有効な出店者トークンでは、自分専用の接続ページが返る
// - 無効・消費済み・期限切れ・失効済み（消費で引けない）は理由を
//   区別しない 404 で、提示されたトークンやイベント情報を漏らさない
// - HEAD・プリフェッチでは消費しない
// - noindex / no-store 等のヘッダが付く
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  consumeAiConnectToken: vi.fn(),
}));

vi.mock('@/lib/ai-connect-token', () => ({
  consumeAiConnectToken: mocks.consumeAiConnectToken,
}));

import { GET, HEAD } from './route';

const ORGANIZER_TOKEN =
  'ptl_a.event-1.key12345.token12345.secret-secret-secret-secret';
const EXHIBITOR_TOKEN =
  'ptl_e.event-1.key12345.token12345.secret-secret-secret-secret';
const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

function requestFor(token: string, headers?: Record<string, string>) {
  return new Request(`https://example.com/ai-connect/${token}`, { headers });
}

function paramsFor(token: string) {
  return { params: Promise.resolve({ key: token }) };
}

beforeEach(() => {
  mocks.consumeAiConnectToken.mockReset();
  mocks.consumeAiConnectToken.mockResolvedValue(null);
});

describe('GET /ai-connect/[key]', () => {
  it('有効な主催者トークンでは接続ページ全文が返る', async () => {
    mocks.consumeAiConnectToken.mockResolvedValue({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });

    const res = await GET(
      requestFor(ORGANIZER_TOKEN),
      paramsFor(ORGANIZER_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(mocks.consumeAiConnectToken).toHaveBeenCalledWith(ORGANIZER_TOKEN);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // 1回限りであることと、全て読み取る指示が冒頭に入る
    expect(body).toContain('この連携URLは1度だけ開けるリンクです');
    expect(body).toContain('今この取得で全て読み取り');
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    expect(body).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(body).toContain('はじめの進め方（ガイド付きセットアップ）');
    // ガイド中の {eventId} は実IDに置換済み（冒頭の説明文を除く）
    expect(body).not.toContain('/api/ai/v1/events/{eventId}');
  });

  it('有効な出店者トークンでは自分専用の接続ページが返る', async () => {
    mocks.consumeAiConnectToken.mockResolvedValue({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: EXHIBITOR_KEY,
    });

    const res = await GET(
      requestFor(EXHIBITOR_TOKEN),
      paramsFor(EXHIBITOR_TOKEN),
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('https://example.com/api/ai/v1/me');
    expect(body).toContain(`X-AI-Key: ${EXHIBITOR_KEY}`);
    expect(body).toContain('出店者の自分専用キーで接続した AI へ');
    // 主催者用ベースURL（イベントID入り）は出さない
    expect(body).not.toContain('/api/ai/v1/events/event-1');
  });

  it('Accept が text/html の取得者には同じ本文をHTMLで返す', async () => {
    mocks.consumeAiConnectToken.mockResolvedValue({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });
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
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(body).toContain('<pre>');
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    // 本文中の < > はエスケープされ、生のタグとして混ざらない
    expect(body).not.toContain('＜主催者から受け取ったAI編集キー＞'.replaceAll('＜', '<'));
  });

  it('無効・消費済み・期限切れ・失効済みは同じ404で、情報を漏らさない', async () => {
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

  it('旧形式のキー入りURLや形の違う値は消費せず404になる', async () => {
    for (const bad of [
      'a b',
      ORGANIZER_KEY,
      EXHIBITOR_KEY,
      'x'.repeat(301),
    ]) {
      const res = await GET(requestFor('bad'), paramsFor(bad));
      // キー形式（pta_/pte_）は消費関数まで進むが、トークンとして
      // 引けないため同じ404になる（モックは null を返す）。
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(bad);
    }
  });

  it('照合で障害が起きても詳細やトークンを漏らさない', async () => {
    mocks.consumeAiConnectToken.mockRejectedValue(new Error('firestore down'));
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

describe('HEAD / プリフェッチでは消費しない', () => {
  it('HEAD は空の応答で、消費関数を呼ばない', async () => {
    const res = await HEAD();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mocks.consumeAiConnectToken).not.toHaveBeenCalled();
  });

  it('プリフェッチ取得では消費せず、有効かどうかも明かさない', async () => {
    mocks.consumeAiConnectToken.mockResolvedValue({
      kind: 'organizer',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: null,
      key: ORGANIZER_KEY,
    });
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
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
    }
    expect(mocks.consumeAiConnectToken).not.toHaveBeenCalled();
  });
});
