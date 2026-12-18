// lib/exhibitor-ai-key.test.ts
// 自分専用AIキーの純粋関数: キー文字列の分解、ハッシュ照合、
// ラベル検証。主催者側のキー（チャット用 `ptc_`）と互いに
// 通らないこと（接頭辞の分離）も守る。
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./firebase-admin', () => ({ db: {} }));
vi.mock('./event-store', () => ({ getEvent: vi.fn() }));

import {
  exhibitorAiSecretMatches,
  normalizeExhibitorAiKeyLabel,
  parseExhibitorAiKey,
} from './exhibitor-ai-key';
import { parseAiChatKey } from './chat-ai-key';

describe('parseExhibitorAiKey', () => {
  it('pte_<eventId>.<keyId>.<secret> の形だけ通す', () => {
    expect(
      parseExhibitorAiKey('pte_event-1.key12345.secret-secret-secret'),
    ).toEqual({
      eventId: 'event-1',
      keyId: 'key12345',
      secret: 'secret-secret-secret',
    });
    expect(parseExhibitorAiKey('pte_event-1.key12345')).toBeNull();
    expect(parseExhibitorAiKey('pte_.key12345.secret-secret-secret')).toBeNull();
    expect(parseExhibitorAiKey('event-1.key12345.secret-secret-secret')).toBeNull();
    expect(parseExhibitorAiKey('')).toBeNull();
    expect(parseExhibitorAiKey(null)).toBeNull();
    expect(parseExhibitorAiKey(undefined)).toBeNull();
    expect(parseExhibitorAiKey(123)).toBeNull();
  });

  it('チャット用キー（ptc_）は通らない', () => {
    expect(
      parseExhibitorAiKey('ptc_key12345.secret-secret-secret'),
    ).toBeNull();
  });
});

describe('parseAiChatKey（相互分離）', () => {
  it('自分専用キー（pte_）はチャット用キーの分解を通らない', () => {
    expect(
      parseAiChatKey('pte_event-1.key12345.secret-secret-secret'),
    ).toBeNull();
  });
});

describe('exhibitorAiSecretMatches', () => {
  const secret = 'secret-secret-secret';
  const hash = createHash('sha256').update(secret).digest('hex');

  it('正しい secret だけ一致する', () => {
    expect(exhibitorAiSecretMatches(secret, hash)).toBe(true);
    expect(exhibitorAiSecretMatches('wrong-secret-wrong', hash)).toBe(false);
  });

  it('保存値が壊れていたら一致しない', () => {
    expect(exhibitorAiSecretMatches(secret, null)).toBe(false);
    expect(exhibitorAiSecretMatches(secret, '')).toBe(false);
    expect(exhibitorAiSecretMatches(secret, 'zz')).toBe(false);
    expect(exhibitorAiSecretMatches(secret, 123)).toBe(false);
  });
});

describe('normalizeExhibitorAiKeyLabel', () => {
  it('未指定は空文字、長すぎる名前はエラー', () => {
    expect(normalizeExhibitorAiKeyLabel(undefined)).toBe('');
    expect(normalizeExhibitorAiKeyLabel(null)).toBe('');
    expect(normalizeExhibitorAiKeyLabel('  自分のClaude  ')).toBe('自分のClaude');
    expect(() => normalizeExhibitorAiKeyLabel('あ'.repeat(41))).toThrow();
    expect(() => normalizeExhibitorAiKeyLabel(123)).toThrow();
  });
});
