// app/ai-connect/[key]/route.test.ts
// AI接続URL（/ai-connect/{key}）:
// - 有効な主催者キーでは、説明・ベースURL・キーが入ったページが返る
// - 有効な出店者キーでは、自分専用の接続ページが返る
// - 無効・失効済み（照合で引けない）キーは理由を区別しない 404 で、
//   提示されたキーやイベント情報を本文に漏らさない
// - noindex / no-store 等のヘッダが付く
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findAiEditKey: vi.fn(),
  findExhibitorAiKey: vi.fn(),
}));

vi.mock('@/lib/event-ai-edit', () => ({
  findAiEditKey: mocks.findAiEditKey,
}));
vi.mock('@/lib/exhibitor-ai-key', () => ({
  findExhibitorAiKey: mocks.findExhibitorAiKey,
}));

import { GET } from './route';

const ORGANIZER_KEY = 'pta_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

function requestFor(key: string) {
  return new Request(`https://example.com/ai-connect/${key}`);
}

function paramsFor(key: string) {
  return { params: Promise.resolve({ key }) };
}

beforeEach(() => {
  mocks.findAiEditKey.mockReset();
  mocks.findExhibitorAiKey.mockReset();
  mocks.findAiEditKey.mockResolvedValue(null);
  mocks.findExhibitorAiKey.mockResolvedValue(null);
});

describe('GET /ai-connect/[key]', () => {
  it('有効な主催者キーでは接続ページ全文が返る', async () => {
    mocks.findAiEditKey.mockResolvedValue({
      eventId: 'event-1',
      keyId: 'key12345',
      label: '自宅のClaude',
    });

    const res = await GET(requestFor(ORGANIZER_KEY), paramsFor(ORGANIZER_KEY));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(body).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(body).toContain(`X-AI-Key: ${ORGANIZER_KEY}`);
    expect(body).toContain(
      'ベースURLには私のイベントIDが入っています。ガイド中の {eventId} はこのベースURLのイベントID部分です（下のガイドでは既に実IDに置き換え済みです）。イベントIDやURLを推測したり組み立て直したりせず、このベースURLをそのまま使ってください。',
    );
    expect(body).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(body).toContain('はじめの進め方（ガイド付きセットアップ）');
    // ガイド中の {eventId} は実IDに置き換え済み（冒頭の説明文を除く）
    expect(body).not.toContain('/api/ai/v1/events/{eventId}');
    // 出店者側の照合までは進まない
    expect(mocks.findExhibitorAiKey).not.toHaveBeenCalled();
  });

  it('有効な出店者キーでは自分専用の接続ページが返る', async () => {
    mocks.findExhibitorAiKey.mockResolvedValue({
      eventId: 'event-1',
      exhibitorId: 'shop-1',
      keyId: 'key12345',
      label: '自分のAI',
    });

    const res = await GET(requestFor(EXHIBITOR_KEY), paramsFor(EXHIBITOR_KEY));
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('https://example.com/api/ai/v1/me');
    expect(body).toContain(`X-AI-Key: ${EXHIBITOR_KEY}`);
    expect(body).toContain('出店者の自分専用キーで接続した AI へ');
    // 主催者用ベースURL（イベントID入り）は出さない
    expect(body).not.toContain('/api/ai/v1/events/event-1');
    expect(mocks.findAiEditKey).not.toHaveBeenCalled();
  });

  it('無効・失効済みのキーは同じ404で、キーや情報を漏らさない', async () => {
    const res = await GET(requestFor(ORGANIZER_KEY), paramsFor(ORGANIZER_KEY));
    const body = await res.text();

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(body).toContain('この接続URLは使えません');
    expect(body).not.toContain(ORGANIZER_KEY);
    expect(body).not.toContain('X-AI-Key');
    expect(body).not.toContain('/api/ai/v1/events/');
  });

  it('キーの形から外れる値は照合せず404になる', async () => {
    for (const bad of ['a b', 'ptc_key12345.secret-secret-secret', 'x'.repeat(201)]) {
      const res = await GET(requestFor('bad'), paramsFor(bad));
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(bad);
    }
    expect(mocks.findAiEditKey).not.toHaveBeenCalled();
    expect(mocks.findExhibitorAiKey).not.toHaveBeenCalled();
  });

  it('照合で障害が起きても詳細やキーを漏らさない', async () => {
    mocks.findAiEditKey.mockRejectedValue(new Error('firestore down'));
    const res = await GET(requestFor(ORGANIZER_KEY), paramsFor(ORGANIZER_KEY));
    const body = await res.text();
    expect(res.status).toBe(503);
    expect(body).not.toContain(ORGANIZER_KEY);
    expect(body).not.toContain('firestore down');
  });
});
