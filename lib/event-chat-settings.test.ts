// lib/event-chat-settings.test.ts
// EVENT 用チャット設定（特設サイトなし・来場者画面1面）の純粋関数:
// 既定値、保存時正規化（有料は金額必須・範囲）、読み取り時の防御的
// 変換、表示判定、出店者のひとこと検証。
import { describe, expect, it } from 'vitest';
import {
  chatAnyFunctionOn,
  emptyEventChatSettings,
  eventChatVisible,
  normalizeEventChatSettings,
  parseEventChatSettings,
  validateShopChatComment,
} from './event-chat-settings';

describe('emptyEventChatSettings', () => {
  it('既定は全オフ（導入前イベントの読み取り先）', () => {
    const chat = emptyEventChatSettings();
    expect(chat.enabled).toBe(false);
    expect(chat.displayApp).toBe(false);
    expect(chat.shopMode).toBe('off');
    expect(chat.shopChatPrice).toBeNull();
    expect(chat.aiAutoReply).toBe(false);
    expect(eventChatVisible(chat)).toBe(false);
  });
});

describe('normalizeEventChatSettings', () => {
  it('有料モードは金額必須で、範囲外はエラー', () => {
    expect(() =>
      normalizeEventChatSettings({ shopMode: 'paid' }),
    ).toThrow();
    expect(() =>
      normalizeEventChatSettings({ shopMode: 'paid', shopChatPrice: 10 }),
    ).toThrow();
    expect(
      normalizeEventChatSettings({ shopMode: 'paid', shopChatPrice: 3000 })
        .shopChatPrice,
    ).toBe(3000);
  });

  it('無料モードでは金額は必須ではない（入力があれば保持する）', () => {
    const chat = normalizeEventChatSettings({ shopMode: 'free' });
    expect(chat.shopChatPrice).toBeNull();
    const withPrice = normalizeEventChatSettings({
      shopMode: 'free',
      shopChatPrice: 3000,
    });
    expect(withPrice.shopChatPrice).toBe(3000);
  });

  it('未知の shopMode はエラー', () => {
    expect(() =>
      normalizeEventChatSettings({ shopMode: 'unknown' }),
    ).toThrow();
  });
});

describe('parseEventChatSettings', () => {
  it('壊れた値は既定（全オフ）に倒す', () => {
    expect(parseEventChatSettings(null)).toEqual(emptyEventChatSettings());
    expect(parseEventChatSettings('broken')).toEqual(
      emptyEventChatSettings(),
    );
    const parsed = parseEventChatSettings({
      enabled: 'yes',
      shopMode: 'paid',
    });
    // 型の合わない boolean はオフに倒し、金額の無い有料は表示判定で
    // 使われない（enabled が false のため出ない）
    expect(parsed.enabled).toBe(false);
    expect(parsed.shopChatPrice).toBeNull();
    expect(eventChatVisible(parsed)).toBe(false);
  });

  it('保存済みの値はそのまま読める', () => {
    const stored = {
      ...emptyEventChatSettings(),
      enabled: true,
      displayApp: true,
      inquiryEnabled: true,
      organizerComment: '受付は本部です',
    };
    expect(parseEventChatSettings(stored)).toEqual(stored);
  });
});

describe('eventChatVisible / chatAnyFunctionOn', () => {
  it('マスター・表示・機能の3点が揃ったときだけ表示できる', () => {
    const base = {
      ...emptyEventChatSettings(),
      enabled: true,
      displayApp: true,
      inquiryEnabled: true,
    };
    expect(eventChatVisible(base)).toBe(true);
    expect(eventChatVisible({ ...base, enabled: false })).toBe(false);
    expect(eventChatVisible({ ...base, displayApp: false })).toBe(false);
    expect(
      eventChatVisible({ ...base, inquiryEnabled: false }),
    ).toBe(false);
  });

  it('出店者ペアだけでも機能オンとして数える', () => {
    const chat = {
      ...emptyEventChatSettings(),
      organizerShopEnabled: true,
    };
    expect(chatAnyFunctionOn(chat)).toBe(true);
  });
});

describe('validateShopChatComment', () => {
  it('改行を除き、上限を超えたらエラー', () => {
    expect(validateShopChatComment('  こんにちは\nよろしく  ')).toBe(
      'こんにちは よろしく',
    );
    expect(validateShopChatComment(undefined)).toBe('');
    expect(() => validateShopChatComment('あ'.repeat(61))).toThrow();
    expect(() => validateShopChatComment(123)).toThrow();
  });
});
