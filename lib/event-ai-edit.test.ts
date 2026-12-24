// lib/event-ai-edit.test.ts
// 主催者のAI編集キー基盤の純粋関数:
// - キー形式（pta_）と他キー（ptc_/pte_）の分離
// - ハッシュ照合とラベル検証
// - レート制限（分・日ウィンドウ、再試行秒数）
// - イベント設定・チャット設定の差分要約（確認カードと履歴の文面）
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collectionGroup: vi.fn(),
}));

vi.mock('./firebase-admin', () => ({
  db: { collectionGroup: mocks.collectionGroup },
}));

import {
  AI_EDIT_RATE_LIMIT_PER_DAY,
  AI_EDIT_RATE_LIMIT_PER_MINUTE,
  aiEditJstDayKey,
  aiEditKeyLookupHash,
  aiEditSecretMatches,
  findAiEditKey,
  isAiEditKeyExpired,
  emptyAiEditQuotaState,
  evaluateAiEditQuota,
  normalizeAiEditKeyLabel,
  parseAiEditKey,
  pickAiEventSettings,
  readAiEditQuotaState,
  summarizeChatSettingsDiff,
  summarizeEventSettingsDiff,
} from './event-ai-edit';
import type { EventConfig } from './event';
import { emptyEventChatSettings } from './event-chat-settings';

const SECRET = 'secret-secret-secret';
const HASH = createHash('sha256').update(SECRET).digest('hex');

function baseEvent(partial: Partial<EventConfig> = {}): EventConfig {
  return {
    id: 'event-1',
    name: 'テスト展示会',
    ownerUid: 'owner-1',
    startDate: '2026-12-31',
    endDate: '2027-01-02',
    resetMode: 'full-daily',
    resetTime: '04:00',
    subscriberCap: 50000,
    channels: [],
    venueMap: null,
    pins: [],
    defaultLocale: 'ja',
    admissionQrEnabled: false,
    links: [],
    appIconUrl: null,
    bandDisplayName: null,
    couponCap: 100,
    chat: emptyEventChatSettings(),
    backupRetentionDays: 30,
    status: 'draft',
    lastResetDate: null,
    finalizedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  };
}

describe('parseAiEditKey', () => {
  it('pta_<keyId>.<secret> の形だけ通す', () => {
    expect(parseAiEditKey(`pta_key12345.${SECRET}`)).toEqual({
      keyId: 'key12345',
      secret: SECRET,
    });
    expect(parseAiEditKey('pta_key12345.short')).toBeNull();
    expect(parseAiEditKey('pta_short.secret-secret-secret')).toBeNull();
    expect(parseAiEditKey('pta_key12345')).toBeNull();
    expect(parseAiEditKey('key12345.secret-secret-secret')).toBeNull();
    expect(parseAiEditKey('')).toBeNull();
    expect(parseAiEditKey(null)).toBeNull();
    expect(parseAiEditKey(undefined)).toBeNull();
    expect(parseAiEditKey(123)).toBeNull();
  });

  it('チャット用キー（ptc_）と自分専用キー（pte_）は通らない', () => {
    expect(parseAiEditKey(`ptc_key12345.${SECRET}`)).toBeNull();
    expect(parseAiEditKey(`pte_event-1.key12345.${SECRET}`)).toBeNull();
  });
});

describe('aiEditSecretMatches', () => {
  it('正しい secret だけ一致する', () => {
    expect(aiEditSecretMatches(SECRET, HASH)).toBe(true);
    expect(aiEditSecretMatches('wrong-secret-wrong', HASH)).toBe(false);
  });

  it('保存値が壊れていたら一致しない', () => {
    expect(aiEditSecretMatches(SECRET, null)).toBe(false);
    expect(aiEditSecretMatches(SECRET, '')).toBe(false);
    expect(aiEditSecretMatches(SECRET, 'zz')).toBe(false);
    expect(aiEditSecretMatches(SECRET, 123)).toBe(false);
  });
});

describe('normalizeAiEditKeyLabel', () => {
  it('未指定は空文字、前後の空白を落とす', () => {
    expect(normalizeAiEditKeyLabel(undefined)).toBe('');
    expect(normalizeAiEditKeyLabel(null)).toBe('');
    expect(normalizeAiEditKeyLabel('  自分のClaude  ')).toBe('自分のClaude');
  });

  it('長すぎる名前と文字列以外はエラー', () => {
    expect(() => normalizeAiEditKeyLabel('あ'.repeat(41))).toThrow();
    expect(() => normalizeAiEditKeyLabel(123)).toThrow();
  });
});

describe('evaluateAiEditQuota', () => {
  const now = new Date('2026-12-31T00:00:30.000Z');

  it('JST の日付キーを作る', () => {
    expect(aiEditJstDayKey(new Date('2026-12-31T14:59:00.000Z'))).toBe(
      '2026-12-31',
    );
    expect(aiEditJstDayKey(new Date('2026-12-31T15:00:00.000Z'))).toBe(
      '2027-01-01',
    );
  });

  it('範囲内なら分・日の両方を1回分消費する', () => {
    const result = evaluateAiEditQuota(emptyAiEditQuotaState(now), now);
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error('allowed expected');
    expect(result.state.minuteCount).toBe(1);
    expect(result.state.dayCount).toBe(1);
  });

  it('分上限に達したら消費せず、分の終わりまでの秒数を返す', () => {
    const state = {
      ...emptyAiEditQuotaState(now),
      minuteCount: AI_EDIT_RATE_LIMIT_PER_MINUTE,
      dayCount: 10,
    };
    const result = evaluateAiEditQuota(state, now);
    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error('denied expected');
    expect(result.retryAfterSeconds).toBe(30);
    expect(result.state.minuteCount).toBe(AI_EDIT_RATE_LIMIT_PER_MINUTE);
    expect(result.state.dayCount).toBe(10);
  });

  it('日上限に達したら消費せず、長めの再試行秒数を返す', () => {
    const state = {
      ...emptyAiEditQuotaState(now),
      minuteCount: 0,
      dayCount: AI_EDIT_RATE_LIMIT_PER_DAY,
    };
    const result = evaluateAiEditQuota(state, now);
    expect(result.allowed).toBe(false);
    if (result.allowed) throw new Error('denied expected');
    expect(result.retryAfterSeconds).toBe(3600);
    expect(result.state.dayCount).toBe(AI_EDIT_RATE_LIMIT_PER_DAY);
  });

  it('ウィンドウが変わっていれば数え直す', () => {
    const stale = {
      minuteKey: Math.floor(now.getTime() / 60000) - 1,
      minuteCount: AI_EDIT_RATE_LIMIT_PER_MINUTE,
      dayKey: '2026-12-30',
      dayCount: AI_EDIT_RATE_LIMIT_PER_DAY,
    };
    const result = evaluateAiEditQuota(stale, now);
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error('allowed expected');
    expect(result.state.minuteCount).toBe(1);
    expect(result.state.dayCount).toBe(1);
    expect(result.state.dayKey).toBe('2026-12-31');
  });

  it('保存値が欠けていても初期状態として読む', () => {
    expect(readAiEditQuotaState(undefined)).toEqual({
      minuteKey: 0,
      minuteCount: 0,
      dayKey: '',
      dayCount: 0,
    });
    expect(
      readAiEditQuotaState({
        quotaMinuteKey: 10,
        quotaMinuteCount: 3,
        quotaDayKey: '2026-12-31',
        quotaDayCount: 20,
      }),
    ).toEqual({
      minuteKey: 10,
      minuteCount: 3,
      dayKey: '2026-12-31',
      dayCount: 20,
    });
  });
});

describe('pickAiEventSettings / summarizeEventSettingsDiff', () => {
  it('AI向け項目だけを取り出し、契約枠や所有者情報は含めない', () => {
    const settings = pickAiEventSettings(baseEvent());
    expect(Object.keys(settings).sort()).toEqual([
      'admissionQrEnabled',
      'backupRetentionDays',
      'defaultLocale',
      'endDate',
      'links',
      'name',
      'resetMode',
      'resetTime',
      'startDate',
      'status',
    ]);
    expect(settings).not.toHaveProperty('subscriberCap');
    expect(settings).not.toHaveProperty('couponCap');
    expect(settings).not.toHaveProperty('ownerUid');
  });

  it('差分が無ければ空、変更は確認に使える要約行になる', () => {
    const before = pickAiEventSettings(baseEvent());
    expect(summarizeEventSettingsDiff(before, { ...before })).toEqual([]);

    const after = pickAiEventSettings(
      baseEvent({
        name: '春の展示会',
        startDate: '2027-03-01',
        endDate: '2027-03-03',
        status: 'live',
        admissionQrEnabled: true,
        links: [{ title: '公式', url: 'https://example.com' }],
      }),
    );
    const lines = summarizeEventSettingsDiff(before, after);
    expect(lines).toContain('イベント名を「春の展示会」に変更しました');
    expect(lines).toContain('開催期間を 2027-03-01 〜 2027-03-03 に変更しました');
    expect(lines).toContain('イベントの状態を「開催中」に変更しました');
    expect(lines).toContain('入場用QRの取り込みを有効にしました');
    expect(lines).toContain('主催者リンクを 1 件に変更しました');
  });
});

describe('summarizeChatSettingsDiff', () => {
  it('オンオフ・有料設定・ひとこと・アイコンの差分を要約する', () => {
    const before = emptyEventChatSettings();
    const after = {
      ...before,
      enabled: true,
      inquiryEnabled: true,
      shopMode: 'paid' as const,
      shopChatPrice: 3000,
      organizerComment: '受付はこちら',
      organizerIconUrl: 'https://example.com/icon.png',
    };
    const lines = summarizeChatSettingsDiff(before, after);
    expect(lines).toContain('チャット全体をオンにしました');
    expect(lines).toContain('問い合わせチャット（来場者↔主催者）をオンにしました');
    expect(lines).toContain('出店者チャット（来場者↔出店者）を「有料」にしました');
    expect(lines).toContain('有料チャットの金額を 3000 円に変更しました');
    expect(lines).toContain('主催者のひとことを「受付はこちら」に変更しました');
    expect(lines).toContain('主催者のチャットアイコンを変更しました');
    expect(summarizeChatSettingsDiff(before, { ...before })).toEqual([]);
  });
});


describe('findAiEditKey（接続URL用にキー単体から引く）', () => {
  const KEY = `pta_key12345.${SECRET}`;

  function fakeSnap(docs: Array<Record<string, unknown>>) {
    return {
      docs: docs.map((data) => ({
        id: 'key12345',
        data: () => data,
        ref: { parent: { parent: { id: 'event-1' } } },
      })),
    };
  }

  function stubLookup(docs: Array<Record<string, unknown>>) {
    const where = vi.fn(() => ({ get: async () => fakeSnap(docs) }));
    mocks.collectionGroup.mockReturnValue({ where });
    return where;
  }

  it('検索用ハッシュで引き、secret の本照合を通ったキーだけ返す', async () => {
    const where = stubLookup([
      { label: '自宅のClaude', hash: HASH, revokedAt: null },
    ]);
    await expect(findAiEditKey(KEY)).resolves.toEqual({
      eventId: 'event-1',
      keyId: 'key12345',
      label: '自宅のClaude',
    });
    expect(mocks.collectionGroup).toHaveBeenCalledWith('aiEditKeys');
    expect(where).toHaveBeenCalledWith(
      'keyLookupHash',
      '==',
      aiEditKeyLookupHash(KEY),
    );
    // 検索用ハッシュはキー全体の SHA-256（secret のハッシュとは別）
    expect(aiEditKeyLookupHash(KEY)).toBe(
      createHash('sha256').update(KEY, 'utf8').digest('hex'),
    );
    expect(aiEditKeyLookupHash(KEY)).not.toBe(HASH);
  });

  it('失効済み・期限切れ・secret 不一致は引けない', async () => {
    stubLookup([{ label: '', hash: HASH, revokedAt: '2026-12-24T00:00:00Z' }]);
    await expect(findAiEditKey(KEY)).resolves.toBeNull();

    stubLookup([
      { label: '', hash: HASH, revokedAt: null, expiresAt: '2020-01-01T00:00:00Z' },
    ]);
    await expect(findAiEditKey(KEY)).resolves.toBeNull();

    stubLookup([{ label: '', hash: 'deadbeef', revokedAt: null }]);
    await expect(findAiEditKey(KEY)).resolves.toBeNull();

    // keyLookupHash を持たない既存キーは候補に上がらない
    stubLookup([]);
    await expect(findAiEditKey(KEY)).resolves.toBeNull();
  });

  it('形の違うキー（pte_ / 空）は検索せず null', async () => {
    mocks.collectionGroup.mockClear();
    await expect(
      findAiEditKey(`pte_event-1.key12345.${SECRET}`),
    ).resolves.toBeNull();
    await expect(findAiEditKey('')).resolves.toBeNull();
    await expect(findAiEditKey(null)).resolves.toBeNull();
    expect(mocks.collectionGroup).not.toHaveBeenCalled();
  });

  it('isAiEditKeyExpired は expiresAt が過去のときだけ true', () => {
    const now = new Date('2026-12-24T00:00:00Z');
    expect(isAiEditKeyExpired(undefined, now)).toBe(false);
    expect(isAiEditKeyExpired({}, now)).toBe(false);
    expect(isAiEditKeyExpired({ expiresAt: '2026-12-25T00:00:00Z' }, now)).toBe(false);
    expect(isAiEditKeyExpired({ expiresAt: '2026-12-23T00:00:00Z' }, now)).toBe(true);
  });
});
