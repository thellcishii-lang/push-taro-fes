// lib/ai-connect-token.test.ts
// AI連携URLの1回限りトークン:
// - 発行から24時間以内・未消費・キー有効なら1回だけキーが返る
// - 2回目・期限切れ・キー失効・secret 不一致はすべて null
// - 同時取得でも成功は1つだけ（トランザクション）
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
  AI_CONNECT_TOKEN_TTL_MS,
  consumeAiConnectToken,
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
    expect(prepared.data.consumedAt).toBeNull();
  });

  it('形の違う値は parse できない', () => {
    expect(parseAiConnectToken('pta_key12345.secret-secret-secret')).toBeNull();
    expect(parseAiConnectToken('ptl_x.event-1.key12345.token12345.secret')).toBeNull();
    expect(parseAiConnectToken('')).toBeNull();
    expect(parseAiConnectToken(null)).toBeNull();
  });
});

describe('consumeAiConnectToken', () => {
  it('1回だけキーが返り、2回目は null で暗号文も消えている', async () => {
    const prepared = setupOrganizer();
    const first = await consumeAiConnectToken(prepared.token, NOW);
    expect(first?.key).toBe(KEY);
    expect(first?.kind).toBe('organizer');
    expect(first?.eventId).toBe('event-1');

    const saved = mocks.store.get(
      `events/event-1/aiConnectTokens/${prepared.ref.id}`,
    );
    expect(saved?.consumedAt).toEqual(NOW);
    expect(saved?.encryptedKey).toBeNull();

    const second = await consumeAiConnectToken(prepared.token, NOW);
    expect(second).toBeNull();
  });

  it('同時取得でも成功は1つだけ', async () => {
    const prepared = setupOrganizer();
    const results = await Promise.all([
      consumeAiConnectToken(prepared.token, NOW),
      consumeAiConnectToken(prepared.token, NOW),
      consumeAiConnectToken(prepared.token, NOW),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)?.key).toBe(KEY);
  });

  it('発行から24時間を過ぎたら null（境界ちょうども期限切れ）', async () => {
    const prepared = setupOrganizer();
    const justBefore = new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS - 1);
    // 期限直前はまだ有効なはずだが、消費してしまうため別トークンで確認する
    const other = setupOrganizer();
    expect((await consumeAiConnectToken(other.token, justBefore))?.key).toBe(KEY);

    const atExpiry = new Date(NOW.getTime() + AI_CONNECT_TOKEN_TTL_MS);
    expect(await consumeAiConnectToken(prepared.token, atExpiry)).toBeNull();
    const saved = mocks.store.get(
      `events/event-1/aiConnectTokens/${prepared.ref.id}`,
    );
    expect(saved?.encryptedKey).toBeNull();
    expect(saved?.consumedAt).toBeNull();
  });

  it('キーが失効していたら null', async () => {
    const prepared = setupOrganizer();
    mocks.store.set('events/event-1/aiEditKeys/key12345', {
      label: '自分のAI',
      revokedAt: NOW,
    });
    expect(await consumeAiConnectToken(prepared.token, NOW)).toBeNull();
  });

  it('secret が違えば null で、暗号文は消えない（正しいURLはまだ使える）', async () => {
    const prepared = setupOrganizer();
    const parsed = parseAiConnectToken(prepared.token);
    const wrong = prepared.token.replace(
      parsed?.secret as string,
      'wrong-secret-wrong-secret-wrong-secret-1234',
    );
    expect(await consumeAiConnectToken(wrong, NOW)).toBeNull();
    expect((await consumeAiConnectToken(prepared.token, NOW))?.key).toBe(KEY);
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
    expect(await consumeAiConnectToken(prepared.token, NOW)).toBeNull();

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
    const consumed = await consumeAiConnectToken(again.token, NOW);
    expect(consumed?.kind).toBe('exhibitor');
    expect(consumed?.exhibitorId).toBe('shop-1');
    expect(consumed?.key).toBe('pte_event-1.key12345.secret-secret-secret');
  });
});
