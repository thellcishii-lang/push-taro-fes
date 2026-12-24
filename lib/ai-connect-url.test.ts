// lib/ai-connect-url.test.ts
// 連携URL（{origin}/ai-connect/{token}）の組み立て。
import { describe, expect, it } from 'vitest';
import { buildAiConnectUrl } from './ai-connect-url';

describe('buildAiConnectUrl', () => {
  it('origin の末尾スラッシュを落とし、トークンをパスに入れる', () => {
    expect(
      buildAiConnectUrl({
        origin: 'https://example.com/',
        token: 'ptl_a.event-1.key12345.token12345.secret-secret-secret',
      }),
    ).toBe('https://example.com/ai-connect/ptl_a.event-1.key12345.token12345.secret-secret-secret');
  });

  it('トークンはURLエンコードする', () => {
    expect(
      buildAiConnectUrl({ origin: 'https://example.com', token: 'a b/c' }),
    ).toBe('https://example.com/ai-connect/a%20b%2Fc');
  });
});
