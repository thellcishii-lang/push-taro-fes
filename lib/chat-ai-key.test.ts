// lib/chat-ai-key.test.ts
// チャット用 AI キーの純粋関数: 鍵文字列の分解、ハッシュ照合、
// ラベル検証。保存はハッシュだけで平文を残さない前提の照合。
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./firebase-admin', () => ({ db: {} }));
vi.mock('./event-store', () => ({ getEvent: vi.fn() }));

import {
  aiChatSecretMatches,
  normalizeAiChatKeyLabel,
  parseAiChatKey,
} from './chat-ai-key';

describe('parseAiChatKey', () => {
  it('ptc_<keyId>.<secret> の形だけ通す', () => {
    expect(parseAiChatKey('ptc_abc12345.secret-secret-secret')).toEqual({
      keyId: 'abc12345',
      secret: 'secret-secret-secret',
    });
    expect(parseAiChatKey('ptc_abc.secret')).toBeNull();
    expect(parseAiChatKey('abc12345.secret-secret-secret')).toBeNull();
    expect(parseAiChatKey('')).toBeNull();
    expect(parseAiChatKey(null)).toBeNull();
    expect(parseAiChatKey(123)).toBeNull();
  });
});

describe('aiChatSecretMatches', () => {
  const secret = 'secret-secret-secret';
  const hash = createHash('sha256').update(secret).digest('hex');

  it('正しい secret だけ一致する', () => {
    expect(aiChatSecretMatches(secret, hash)).toBe(true);
    expect(aiChatSecretMatches('wrong-secret-wrong', hash)).toBe(false);
  });

  it('保存値が壊れていたら一致しない', () => {
    expect(aiChatSecretMatches(secret, null)).toBe(false);
    expect(aiChatSecretMatches(secret, '')).toBe(false);
    expect(aiChatSecretMatches(secret, 'zz')).toBe(false);
    expect(aiChatSecretMatches(secret, 123)).toBe(false);
  });
});

describe('normalizeAiChatKeyLabel', () => {
  it('未指定は空文字、長すぎる名前はエラー', () => {
    expect(normalizeAiChatKeyLabel(undefined)).toBe('');
    expect(normalizeAiChatKeyLabel('  自動返信AI  ')).toBe('自動返信AI');
    expect(() => normalizeAiChatKeyLabel('あ'.repeat(41))).toThrow();
    expect(() => normalizeAiChatKeyLabel(123)).toThrow();
  });
});
