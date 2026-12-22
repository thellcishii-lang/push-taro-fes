// lib/event-register-multitoken.test.ts
// プッシュ複数宛先（開く場所ごとのトークン集合）と通知オフの検証:
// - 別の開き方のトークンが加わっても前のトークンの通知が止まらない
// - 再登録で入場用QRの保存内容を消さない（merge 保存）
// - 上限超過の古いトークンだけ言語・チャンネルの両トピックから外す
// - 通知オフで全トークンが両トピックから外れ、heal で戻らず、
//   明示有効化で戻る。ミュート判定失敗時はオフ側に倒れる（fail-closed）
// - リセット後の付け直しで、端末側から送られたチャンネル選択が戻る
import { beforeEach, describe, expect, it, vi } from 'vitest';

type DocRef = { __kind: string; __id: string };

const mocks = vi.hoisted(() => ({
  subscribers: new Map<string, Record<string, unknown>>(),
  members: new Map<string, Record<string, unknown>>(),
  subscribeToTopic: vi.fn(async (_tokens: string[], _topic: string) => ({})),
  unsubscribeFromTopic: vi.fn(async (_tokens: string[], _topic: string) => ({})),
  muted: false,
  muteCheckFails: false,
  setMutedCalls: [] as Array<[string, string, boolean]>,
}));

vi.mock('./firebase-admin', () => {
  const storeFor = (kind: string) =>
    kind === 'subscribers' ? mocks.subscribers : mocks.members;
  const docRef = (kind: string, id: string) => ({
    __kind: kind,
    __id: id,
    get: async () => {
      const data = storeFor(kind).get(id);
      return { exists: Boolean(data), id, data: () => data };
    },
    update: async (patch: Record<string, unknown>) => {
      const current = storeFor(kind).get(id);
      if (current) Object.assign(current, patch);
    },
    set: async (
      data: Record<string, unknown>,
      options?: { merge?: boolean },
    ) => {
      const current = options?.merge ? storeFor(kind).get(id) : undefined;
      storeFor(kind).set(id, { ...current, ...data });
    },
  });
  return {
    db: {
      collection: (_name: string) => ({
        doc: (_eventId: string) => ({
          collection: (sub: string) => ({
            doc: (id: string) => docRef(sub, id),
            count: () => ({
              get: async () => ({
                data: () => ({ count: storeFor(sub).size }),
              }),
            }),
          }),
        }),
      }),
      batch: () => {
        const ops: Array<() => void> = [];
        return {
          set: (
            ref: DocRef,
            data: Record<string, unknown>,
            options?: { merge?: boolean },
          ) => {
            ops.push(() => {
              const current = options?.merge
                ? storeFor(ref.__kind).get(ref.__id)
                : undefined;
              storeFor(ref.__kind).set(ref.__id, { ...current, ...data });
            });
          },
          update: (ref: DocRef, data: Record<string, unknown>) => {
            ops.push(() => {
              const current = storeFor(ref.__kind).get(ref.__id);
              if (current) Object.assign(current, data);
            });
          },
          commit: async () => {
            ops.forEach((op) => op());
          },
        };
      },
    },
    messaging: {
      subscribeToTopic: mocks.subscribeToTopic,
      unsubscribeFromTopic: mocks.unsubscribeFromTopic,
      send: vi.fn(async () => 'message-id'),
    },
    authAdmin: { verifyIdToken: vi.fn() },
  };
});

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => null },
}));

vi.mock('./event-store', () => ({
  getEvent: vi.fn(async () => ({
    id: 'event-1',
    name: 'テストフェス',
    status: 'live',
    startDate: '2026-11-07',
    endDate: '2026-11-09',
    subscriberCap: 50_000,
    defaultLocale: 'ja',
    resetTime: '00:00',
    channels: [
      { id: 'ch-1', name: 'メインステージ' },
      { id: 'ch-2', name: 'フード' },
    ],
  })),
}));

vi.mock('./portal', () => ({
  isPortalEventMuted: vi.fn(async () => {
    if (mocks.muteCheckFails) throw new Error('mute check failed');
    return mocks.muted;
  }),
  setPortalEventMuted: vi.fn(
    async (memberId: string, eventId: string, muted: boolean) => {
      mocks.setMutedCalls.push([memberId, eventId, muted]);
      mocks.muted = muted;
    },
  ),
  recordPortalMembership: vi.fn(async () => undefined),
}));

vi.mock('./portal-link', () => ({
  syncUnifiedPortalTile: vi.fn(async () => undefined),
}));

vi.mock('./member-alias', () => ({
  getMemberAlias: vi.fn(async () => null),
}));

const {
  MAX_SUBSCRIBER_TOKENS,
  disableEventPush,
  getVisitorRegistrationStatus,
  mergeSubscriberTokens,
  registerEventVisitor,
  subscriberTokens,
  updateSubscriberChannels,
  updateSubscriberLanguage,
} = await import('./event-register');
const { memberIdForDevice } = await import('./event-coupon');
const { channelTopic, localeTopic } = await import('./event');
const { SUPPORTED_LOCALES } = await import('./i18n');

const EVENT_ID = 'event-1';
const MEMBER_ID = memberIdForDevice('device-1');
const NOW = new Date('2026-11-08T10:00:00+09:00');

function seedSubscriber(data: Record<string, unknown>) {
  mocks.subscribers.set(MEMBER_ID, { memberId: MEMBER_ID, ...data });
  mocks.members.set(MEMBER_ID, { authMethod: 'device', deviceUid: 'device-1' });
}

function unsubscribedTopics(token: string): string[] {
  return mocks.unsubscribeFromTopic.mock.calls
    .filter((call) => call[0].includes(token))
    .map((call) => call[1])
    .sort();
}

beforeEach(() => {
  mocks.subscribers.clear();
  mocks.members.clear();
  mocks.muted = false;
  mocks.muteCheckFails = false;
  mocks.setMutedCalls.length = 0;
  mocks.subscribeToTopic.mockClear();
  mocks.unsubscribeFromTopic.mockClear();
  mocks.subscribeToTopic.mockResolvedValue({});
  mocks.unsubscribeFromTopic.mockResolvedValue({});
});

describe('subscriberTokens / mergeSubscriberTokens', () => {
  it('旧形式の単一トークンも読める', () => {
    expect(subscriberTokens({ fcmToken: 'a' })).toEqual(['a']);
    expect(subscriberTokens({})).toEqual([]);
    expect(subscriberTokens(null)).toEqual([]);
  });
  it('新形式と旧形式を重複なく合わせる', () => {
    expect(
      subscriberTokens({ fcmTokens: ['a', 'b', 'a', 1, ''], fcmToken: 'c' }),
    ).toEqual(['a', 'b', 'c']);
  });
  it('新しいトークンは末尾へ置き、上限超過は古い順に外す', () => {
    expect(mergeSubscriberTokens(['a', 'b'], 'a')).toEqual({
      tokens: ['b', 'a'],
      dropped: [],
    });
    const full = Array.from({ length: MAX_SUBSCRIBER_TOKENS }, (_, i) => `t${i}`);
    expect(mergeSubscriberTokens(full, 'new')).toEqual({
      tokens: [...full.slice(1), 'new'],
      dropped: ['t0'],
    });
  });
});

describe('registerEventVisitor の複数トークン', () => {
  it('別の開き方のトークンが加わっても、前のトークンの通知は止めない', async () => {
    seedSubscriber({ fcmToken: 'old-token', lang: 'ja', channels: ['ch-1'] });
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'new-token',
      lang: 'ja',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    // 両トークンとも自分の言語以外からだけ外れ、自分の言語に登録される
    const otherTopics = SUPPORTED_LOCALES.filter((locale) => locale !== 'ja')
      .map((locale) => localeTopic(EVENT_ID, locale))
      .sort();
    const oldUnsub = unsubscribedTopics('old-token');
    expect(oldUnsub).toEqual(
      expect.arrayContaining(otherTopics),
    );
    // 旧トークンは自分の言語のトピックからは外されない
    expect(oldUnsub).not.toContain(localeTopic(EVENT_ID, 'ja'));
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['old-token', 'new-token'],
      localeTopic(EVENT_ID, 'ja'),
    ]);
    // チャンネルトピックも全トークンで同期される（選択中 ch-1 の ja）
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['old-token', 'new-token'],
      channelTopic(EVENT_ID, 'ch-1', 'ja'),
    ]);
    expect(mocks.subscribers.get(MEMBER_ID)?.fcmTokens).toEqual([
      'old-token',
      'new-token',
    ]);
    expect(mocks.subscribers.get(MEMBER_ID)?.fcmToken).toBe('new-token');
    // チャンネル選択は引き継がれる
    expect(mocks.subscribers.get(MEMBER_ID)?.channels).toEqual(['ch-1']);
  });

  it('再登録で入場用QRの保存内容を消さない', async () => {
    seedSubscriber({
      fcmToken: 'token-1',
      lang: 'ja',
      admissionQrContent: 'qr-content',
    });
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'token-1',
      lang: 'ja',
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(mocks.subscribers.get(MEMBER_ID)?.admissionQrContent).toBe(
      'qr-content',
    );
  });

  it('上限を超えた古いトークンだけ言語・チャンネルの両トピックから外す', async () => {
    const full = Array.from({ length: MAX_SUBSCRIBER_TOKENS }, (_, i) => `t${i}`);
    seedSubscriber({
      fcmToken: full[full.length - 1],
      fcmTokens: full,
      lang: 'ja',
      channels: ['ch-1'],
    });
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'new-token',
      lang: 'ja',
      now: NOW,
    });
    expect(result.ok).toBe(true);
    const droppedUnsub = unsubscribedTopics('t0');
    for (const locale of SUPPORTED_LOCALES) {
      expect(droppedUnsub).toContain(localeTopic(EVENT_ID, locale));
      expect(droppedUnsub).toContain(channelTopic(EVENT_ID, 'ch-1', locale));
      expect(droppedUnsub).toContain(channelTopic(EVENT_ID, 'ch-2', locale));
    }
    expect(mocks.subscribers.get(MEMBER_ID)?.fcmTokens).toEqual([
      ...full.slice(1),
      'new-token',
    ]);
  });

  it('リセット後の付け直しで、送られたチャンネル選択が戻る', async () => {
    // リセット後 = 購読者レコード無し。端末側で保持した選択を送る
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'token-1',
      lang: 'ja',
      channelIds: ['ch-2'],
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    expect(mocks.subscribers.get(MEMBER_ID)?.channels).toEqual(['ch-2']);
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['token-1'],
      channelTopic(EVENT_ID, 'ch-2', 'ja'),
    ]);
  });
});

describe('通知オフ（disableEventPush）とオフ状態の扱い', () => {
  it('オフにすると全トークンを言語・チャンネルの両トピックから外し、トークンを空にする', async () => {
    seedSubscriber({
      fcmToken: 'token-2',
      fcmTokens: ['token-1', 'token-2'],
      lang: 'ja',
      channels: ['ch-1'],
      admissionQrContent: 'qr-content',
    });
    const result = await disableEventPush(EVENT_ID, MEMBER_ID);
    expect(result).toEqual({ ok: true });
    for (const token of ['token-1', 'token-2']) {
      const topics = unsubscribedTopics(token);
      for (const locale of SUPPORTED_LOCALES) {
        expect(topics).toContain(localeTopic(EVENT_ID, locale));
        expect(topics).toContain(channelTopic(EVENT_ID, 'ch-1', locale));
      }
    }
    const doc = mocks.subscribers.get(MEMBER_ID);
    expect(doc?.fcmTokens).toEqual([]);
    expect(doc?.fcmToken).toBe('');
    // 入場用QRとチャンネル選択は消さない。オフ状態はポータルミュートに記録
    expect(doc?.admissionQrContent).toBe('qr-content');
    expect(doc?.channels).toEqual(['ch-1']);
    expect(mocks.setMutedCalls).toContainEqual([MEMBER_ID, EVENT_ID, true]);
    const status = await getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW);
    expect(status).toMatchObject({ ok: true, pushEnabled: false });
  });

  it('オフのあとは自動付け直し（heal）で勝手に戻らない', async () => {
    mocks.muted = true;
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'token-1',
      lang: 'ja',
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: false });
    expect(mocks.subscribeToTopic).not.toHaveBeenCalled();
    expect(mocks.subscribers.has(MEMBER_ID)).toBe(false);
  });

  it('ミュート判定に失敗したらオフ側に倒れて付け直さない（fail-closed）', async () => {
    mocks.muteCheckFails = true;
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'token-1',
      lang: 'ja',
      now: NOW,
      source: 'heal',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: false });
    expect(mocks.subscribeToTopic).not.toHaveBeenCalled();
  });

  it('明示的な有効化でオフ状態が解除され、トークンが登録される', async () => {
    mocks.muted = true;
    const result = await registerEventVisitor(EVENT_ID, {
      deviceUid: 'device-1',
      fcmToken: 'token-1',
      lang: 'ja',
      now: NOW,
      source: 'explicit',
    });
    expect(result).toEqual({ ok: true, memberId: MEMBER_ID, pushEnabled: true });
    expect(mocks.setMutedCalls).toContainEqual([MEMBER_ID, EVENT_ID, false]);
    expect(mocks.subscribers.get(MEMBER_ID)?.fcmTokens).toEqual(['token-1']);
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['token-1'],
      localeTopic(EVENT_ID, 'ja'),
    ]);
  });
});

describe('言語変更・チャンネル変更の全トークン同期', () => {
  it('言語変更では全トークンを新しい言語のトピックへ付け替える', async () => {
    seedSubscriber({
      fcmToken: 'token-2',
      fcmTokens: ['token-1', 'token-2'],
      lang: 'ja',
      channels: ['ch-1'],
    });
    const result = await updateSubscriberLanguage(EVENT_ID, MEMBER_ID, 'en');
    expect(result).toEqual({ ok: true });
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['token-1', 'token-2'],
      localeTopic(EVENT_ID, 'en'),
    ]);
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['token-1', 'token-2'],
      channelTopic(EVENT_ID, 'ch-1', 'en'),
    ]);
  });

  it('チャンネル変更では全トークンを同期する', async () => {
    seedSubscriber({
      fcmToken: 'token-2',
      fcmTokens: ['token-1', 'token-2'],
      lang: 'ja',
      channels: [],
    });
    const result = await updateSubscriberChannels(EVENT_ID, MEMBER_ID, ['ch-2']);
    expect(result).toEqual({ ok: true, channels: ['ch-2'] });
    expect(mocks.subscribeToTopic.mock.calls).toContainEqual([
      ['token-1', 'token-2'],
      channelTopic(EVENT_ID, 'ch-2', 'ja'),
    ]);
  });
});

describe('getVisitorRegistrationStatus の pushEnabled', () => {
  it('registered の意味は変えず、pushEnabled はトークンとオフ状態で決まる', async () => {
    seedSubscriber({
      fcmToken: 'token-1',
      lang: 'ja',
      channels: ['ch-1'],
      registeredDate: '2026-11-08',
    });
    const on = await getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW);
    expect(on).toEqual({
      ok: true,
      registered: true,
      pushEnabled: true,
      channels: ['ch-1'],
    });
    mocks.muted = true;
    const off = await getVisitorRegistrationStatus(EVENT_ID, MEMBER_ID, NOW);
    expect(off).toMatchObject({ registered: true, pushEnabled: false });
  });
});
