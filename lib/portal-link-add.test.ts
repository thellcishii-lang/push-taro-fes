// lib/portal-link-add.test.ts
// 1タップ追加の同期規則の検証:
// - 未追加の人は自動同期（登録・画面表示）ではタイルを送らない
// - 明示追加（addParticipationToPortal）で初めて送り、成功後に
//   portalAddedAt と控えを残す
// - 追加済み（控えあり）の人は従来どおり自動でバッジ同期する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const store = new Map<string, Record<string, any>>();
  function makeDocRef(path: string): any {
    return {
      id: path.split('/').pop(),
      get: async () => ({
        exists: store.has(path),
        data: () => store.get(path),
      }),
      set: async (data: Record<string, any>) => {
        store.set(path, { ...(store.get(path) ?? {}), ...data });
      },
      collection: (name: string) => ({
        doc: (id: string) => makeDocRef(`${path}/${name}/${id}`),
      }),
    };
  }
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeDocRef(`${name}/${id}`),
    }),
  };
  return { store, db };
});

vi.mock('./firebase-admin', () => ({
  db: fake.db,
  authAdmin: {},
  messaging: {},
}));
vi.mock('firebase-admin/firestore', () => ({
  FieldValue: { serverTimestamp: () => 'server-ts' },
}));
vi.mock('./event', () => ({
  EVENT_SUBCOLLECTIONS: { subscribers: 'subscribers', members: 'members' },
  jstDateString: () => '2026-12-22',
}));
vi.mock('./event-store', () => ({
  getEvent: async (eventId: string) =>
    eventId === 'event-1'
      ? {
          id: 'event-1',
          name: 'サンプルフェス',
          appIconUrl: '',
          defaultLocale: 'ja',
        }
      : null,
}));
vi.mock('./event-push', () => ({
  buildNotices: () => [],
  listCampaigns: async () => [],
}));
vi.mock('./event-coupon', () => ({
  listClaimsByMember: async () => [],
}));
vi.mock('./portal', () => ({
  countUnreadNotices: () => 0,
}));
vi.mock('./i18n', () => ({
  resolveLocale: () => 'ja',
}));
vi.mock('./app-origin', () => ({
  eventVisitorUrl: (eventId: string) => `https://example.com/e/${eventId}`,
}));

const {
  addParticipationToPortal,
  getPortalAddedState,
  syncUnifiedPortalTile,
} = await import('./portal-link');

const SUB_PATH = 'events/event-1/subscribers/member-1';
const fetchFn = vi.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({ success: true }),
}));

beforeEach(() => {
  fake.store.clear();
  fetchFn.mockClear();
  fetchFn.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ success: true }),
  });
  process.env.PORTAL_LINK_SECRET = 'test-secret';
  vi.stubGlobal('fetch', fetchFn);
});

afterEach(() => {
  delete process.env.PORTAL_LINK_SECRET;
  vi.unstubAllGlobals();
});

describe('1タップ追加の同期規則', () => {
  it('未追加の人は自動同期ではタイルを送らない', async () => {
    fake.store.set(SUB_PATH, { lang: 'ja' });
    await expect(
      syncUnifiedPortalTile('event-1', 'member-1', { force: true }),
    ).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(getPortalAddedState('event-1', 'member-1')).resolves.toEqual({
      registered: true,
      added: false,
    });
  });

  it('明示追加でタイルを送り、成功後に追加済みの控えを残す', async () => {
    fake.store.set(SUB_PATH, { lang: 'ja' });
    await expect(addParticipationToPortal('event-1', 'member-1')).resolves.toBe(
      'added',
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://push-taro.com/api/portal/link');
    expect(JSON.parse(init.body as string)).toMatchObject({
      action: 'upsert',
      product: 'fes',
      identityKey: 'member-1',
      destination: { destinationId: 'event-1', name: 'サンプルフェス' },
    });
    const sub = fake.store.get(SUB_PATH);
    expect(typeof sub?.portalAddedAt).toBe('string');
    expect(sub?.portalBadgeSnapshot).toMatchObject({
      syncedDate: '2026-12-22',
    });
    await expect(getPortalAddedState('event-1', 'member-1')).resolves.toEqual({
      registered: true,
      added: true,
    });
  });

  it('追加済みの人は自動でバッジ同期し、明示追加は already-added', async () => {
    fake.store.set(SUB_PATH, {
      lang: 'ja',
      portalBadgeSnapshot: {
        unreadCount: 0,
        couponCount: 0,
        iconUrl: '',
        syncedDate: '2026-12-21',
      },
    });
    await expect(syncUnifiedPortalTile('event-1', 'member-1')).resolves.toBe(
      true,
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await expect(addParticipationToPortal('event-1', 'member-1')).resolves.toBe(
      'already-added',
    );
  });

  it('未登録（購読者レコードなし・日次リセット後）は追加できない', async () => {
    await expect(addParticipationToPortal('event-1', 'member-1')).resolves.toBe(
      'not-registered',
    );
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(getPortalAddedState('event-1', 'member-1')).resolves.toEqual({
      registered: false,
      added: false,
    });
  });

  it('送信に失敗したら追加済みの控えを付けない', async () => {
    fake.store.set(SUB_PATH, { lang: 'ja' });
    fetchFn.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ success: false }),
    });
    await expect(addParticipationToPortal('event-1', 'member-1')).resolves.toBe(
      'failed',
    );
    expect(fake.store.get(SUB_PATH)?.portalAddedAt).toBeUndefined();
    await expect(getPortalAddedState('event-1', 'member-1')).resolves.toEqual({
      registered: true,
      added: false,
    });
  });
});
