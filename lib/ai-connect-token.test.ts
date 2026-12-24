// lib/ai-connect-token.test.ts
// AI連携URLのトークン（DX-taro形。町おこし #100〜#102 の移植）:
// - トークンはドットの無い1文字列。旧形式（ドット区切り）も読める
// - 本文は最初に開いてから30分以内なら何度でも開ける。30分を
//   過ぎると bodyVisible が false になるが、ベースURL接続
//   （中継）用のキーは失効まで返る
// - 未開封のまま24時間経過・キー失効・secret 不一致はすべて null
// - 保存データにキー平文・トークン secret 平文は入らない
import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const store = new Map<string, Record<string, unknown>>();
  let counter = 0;
  let queue: Promise<unknown> = Promise.resolve();

  function docRef(path: string) {
    return {
      id: path.split('/').pop() as string,
      path,
      async get() {
        const data = store.get(path);
        return {
          exists: data !== undefined,
          id: path.split('/').pop(),
          data: () => data,
        };
      },
      async set(data: Record<string, unknown>) {
        store.set(path, { ...data });
      },
      async update(data: Record<string, unknown>) {
        store.set(path, { ...(store.get(path) ?? {}), ...data });
      },
    };
  }
  function collectionRef(path: string) {
    return {
      doc(id?: string) {
        counter += 1;
        return docRef(`${path}/${id ?? `auto${String(counter).padStart(6, '0')}`}`);
      },
    };
  }
  const db = {
    collection(name: string) {
      return {
        doc(id: string) {
          return {
            collection(sub: string) {
              return collectionRef(`${name}/${id}/${sub}`);
            },
          };
        },
      };
    },
    // Firestore のトランザクション直列化を模す（同時実行でも
    // 読み取り→書き込みが交錯しない）。
    runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const run = queue.then(async () => {
        const tx = {
          async get(ref: ReturnType<typeof docRef>) {
            return ref.get();
          },
          update(ref: ReturnType<typeof docRef>, data: Record<string, unknown>) {
            void ref.update(data);
          },
        };
        return fn(tx);
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return { store, db };
});

vi.mock('./firebase-admin', () => ({ db: mocks.db }));

import {
  AI_CONNECT_PAGE_WINDOW_MS,
  AI_CONNECT_TOKEN_TTL_MS,
  openAiConnectToken,
  parseAiConnectToken,
  prepareAiConnectToken,
} from './ai-connect-token';

const NOW = new Date('2026-12-24T00:00:00.000Z');
const KEY = 'pta_key12345.secret-secret-secret';

function setupOrganizer(now: Date = NOW) {
  const prepared = prepareAiConnectToken({
    kind: 'organizer',
    eventId: 'event-1',
    keyId: 'key12345',
    key: KEY,
    now,
  });
  mocks.store.set(
    `events/event-1/aiConnectTokens/${prepared.ref.id}`,
    prepared.data,
  );
  mocks.store.set('events/event-1/aiEditKeys/key12345', {
    label: '自分のAI',
    revokedAt: null,
  });
  return prepared;
}

beforeEach(() => {
  mocks.store.clear();
});

describe('prepareAiConnectToken', () => {
  it('24時間期限で、保存データに平文キー・secret が入らない', () => {
    const prepared = setupOrganizer();
    expect(prepared.expiresAt).toBe(
      new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS).toISOString(),
    );
    const parsed = parseAiConnectToken(prepared.token);
    expect(parsed?.kind).toBe('organizer');
    expect(parsed?.eventId).toBe('event-1');
    expect(parsed?.keyId).toBe('key12345');
    const saved = JSON.stringify(prepared.data);
    expect(saved).not.toContain(KEY);
    expect(saved).not.toContain(parsed?.secret as string);
    expect(prepared.data.openedAt).toBeNull();
    // ドットの無い1文字列（リンク解析で切れない形）
    expect(prepared.token).not.toContain('.');
    expect(prepared.token).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('旧形式（ドット区切り）のトークンも読める', () => {
    const sec = 'a'.repeat(43);
    const legacy = `ptl_a.event-1.key12345.token12345.${sec}`;
    const parsed = parseAiConnectToken(legacy);
    expect(parsed?.kind).toBe('organizer');
    expect(parsed?.eventId).toBe('event-1');
    expect(parsed?.tokenId).toBe('token12345');
  });

  it('形の違う値は parse できない', () => {
    expect(parseAiConnectToken('pta_key12345.secret-secret-secret')).toBeNull();
    expect(parseAiConnectToken('ptl_x.event-1.key12345.token12345.secret')).toBeNull();
    expect(parseAiConnectToken('')).toBeNull();
    expect(parseAiConnectToken(null)).toBeNull();
  });
});

describe('openAiConnectToken', () => {
  it('30分以内なら何度でも開け、暗号文は残る（ベースURL中継用）', async () => {
    const prepared = setupOrganizer();
    const first = await openAiConnectToken(prepared.token, NOW);
    expect(first?.key).toBe(KEY);
    expect(first?.kind).toBe('organizer');
    expect(first?.eventId).toBe('event-1');
    expect(first?.openedAt).toEqual(NOW);
    expect(first?.bodyVisible).toBe(true);

    const saved = mocks.store.get(
      `events/event-1/aiConnectTokens/${prepared.ref.id}`,
    );
    expect(saved?.openedAt).toEqual(NOW);
    expect(saved?.encryptedKey).not.toBeNull();

    const later = new Date(NOW.getTime() + AI_CONNECT_PAGE_WINDOW_MS - 1);
    const second = await openAiConnectToken(prepared.token, later);
    expect(second?.key).toBe(KEY);
    expect(second?.openedAt).toEqual(NOW);
    expect(second?.bodyVisible).toBe(true);
  });

  it('30分を過ぎると本文は非表示だが、キーは失効まで返る', async () => {
    const prepared = setupOrganizer();
    await openAiConnectToken(prepared.token, NOW);
    const afterWindow = new Date(NOW.getTime() + AI_CONNECT_PAGE_WINDOW_MS);
    const opened = await openAiConnectToken(prepared.token, afterWindow);
    expect(opened?.key).toBe(KEY);
    expect(opened?.bodyVisible).toBe(false);
    // 24時間を過ぎても、一度開いていればベースURL接続は使える
    const nextDay = new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS + 1000);
    expect((await openAiConnectToken(prepared.token, nextDay))?.key).toBe(KEY);
  });

  it('同時取得でも開いた時刻は1つに定まる', async () => {
    const prepared = setupOrganizer();
    const results = await Promise.all([
      openAiConnectToken(prepared.token, NOW),
      openAiConnectToken(prepared.token, NOW),
      openAiConnectToken(prepared.token, NOW),
    ]);
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(results.every((r) => r?.key === KEY)).toBe(true);
    expect(results.every((r) => r?.openedAt.getTime() === NOW.getTime())).toBe(
      true,
    );
  });

  it('発行から24時間を過ぎたら null（境界ちょうども期限切れ）', async () => {
    const prepared = setupOrganizer();
    const justBefore = new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS - 1);
    // 期限直前はまだ開ける（別トークンで確認する）
    const other = setupOrganizer();
    expect((await openAiConnectToken(other.token, justBefore))?.key).toBe(KEY);

    const atExpiry = new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS);
    expect(await openAiConnectToken(prepared.token, atExpiry)).toBeNull();
    const saved = mocks.store.get(
      `events/event-1/aiConnectTokens/${prepared.ref.id}`,
    );
    expect(saved?.encryptedKey).toBeNull();
    expect(saved?.openedAt).toBeNull();
  });

  it('キーが失効していたら null', async () => {
    const prepared = setupOrganizer();
    mocks.store.set('events/event-1/aiEditKeys/key12345', {
      label: '自分のAI',
      revokedAt: NOW,
    });
    expect(await openAiConnectToken(prepared.token, NOW)).toBeNull();
  });

  it('secret が違えば null で、暗号文は消えない（正しいURLはまだ使える）', async () => {
    const prepared = setupOrganizer();
    const parsed = parseAiConnectToken(prepared.token);
    const wrong = Buffer.from(
      JSON.stringify([
        'a',
        parsed?.eventId,
        parsed?.keyId,
        parsed?.tokenId,
        'w'.repeat(43),
      ]),
      'utf8',
    ).toString('base64url');
    expect(await openAiConnectToken(wrong, NOW)).toBeNull();
    expect((await openAiConnectToken(prepared.token, NOW))?.key).toBe(KEY);
  });

  it('出店者トークンは本人のキーにだけ紐付く', async () => {
    const prepared = prepareAiConnectToken({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
      now: NOW,
    });
    mocks.store.set(
      `events/event-1/aiConnectTokens/${prepared.ref.id}`,
      prepared.data,
    );
    mocks.store.set('events/event-1/exhibitorAiKeys/key12345', {
      exhibitorId: 'shop-2',
      revokedAt: null,
    });
    expect(await openAiConnectToken(prepared.token, NOW)).toBeNull();

    mocks.store.set('events/event-1/exhibitorAiKeys/key12345', {
      exhibitorId: 'shop-1',
      revokedAt: null,
    });
    // 不一致の確認で暗号文が消えているため、作り直して確認する
    const again = prepareAiConnectToken({
      kind: 'exhibitor',
      eventId: 'event-1',
      keyId: 'key12345',
      exhibitorId: 'shop-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
      now: NOW,
    });
    mocks.store.set(
      `events/event-1/aiConnectTokens/${again.ref.id}`,
      again.data,
    );
    const consumed = await openAiConnectToken(again.token, NOW);
    expect(consumed?.kind).toBe('exhibitor');
    expect(consumed?.exhibitorId).toBe('shop-1');
    expect(consumed?.key).toBe('pte_event-1.key12345.secret-secret-secret');
  });
});
