// lib/ai-connect-url.test.ts
// 接続URL（{origin}/ai-connect/{key}）の組み立て。
import { describe, expect, it } from 'vitest';
import { buildAiConnectUrl } from './ai-connect-url';

describe('buildAiConnectUrl', () => {
  it('origin の末尾スラッシュを落とし、キーをパスに入れる', () => {
    expect(
      buildAiConnectUrl({
        origin: 'https://example.com/',
        key: 'pta_key12345.secret-secret-secret',
      }),
    ).toBe('https://example.com/ai-connect/pta_key12345.secret-secret-secret');
  });

  it('キーはURLエンコードする', () => {
    expect(
      buildAiConnectUrl({ origin: 'https://example.com', key: 'a b/c' }),
    ).toBe('https://example.com/ai-connect/a%20b%2Fc');
  });
});
