// lib/authenticator.test.ts
// Authenticator 連携の検証規則（試行制限・リプレイ防止）と、引き継ぎの
// 付け替え（移動・マージ規則）をフェイク Firestore で検証する。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  store: new Map<string, Record<string, any>>(),
  verifyIdToken: vi.fn(),
  unsubscribeFromTopic: vi.fn(async () => {}),
}));

// ─── フェイク Firestore ───
// パス（collection/doc/...）をキーにした Map で、authenticator.ts と
// portal.ts が使う API 表面（doc/collection/where/limit/batch/
// runTransaction）だけを再現する。
function createFakeFirestore(store: Map<string, Record<string, any>>) {
  const isSentinel = (v: unknown, key: string) =>
    typeof v === 'object' && v !== null && key in (v as Record<string, unknown>);

  function resolveData(
    data: Record<string, unknown>,
    existing: Record<string, any> | undefined,
    merge: boolean,
  ): Record<string, any> {
    const next: Record<string, any> = merge && existing ? { ...existing } : {};
    for (const [field, value] of Object.entries(data)) {
      if (isSentinel(value, '__serverTimestamp')) {
        next[field] = new Date();
      } else if (isSentinel(value, '__arrayUnion')) {
        const cur = Array.isArray(next[field]) ? next[field] : [];
        const add = (value as { __arrayUnion: unknown[] }).__arrayUnion;
        next[field] = [...new Set([...cur, ...add])];
      } else if (isSentinel(value, '__arrayRemove')) {
        const cur = Array.isArray(next[field]) ? next[field] : [];
        const remove = (value as { __arrayRemove: unknown[] }).__arrayRemove;
        next[field] = cur.filter((v: unknown) => !remove.includes(v));
      } else if (isSentinel(value, '__fieldDelete')) {
        delete next[field];
      } else {
        next[field] = value;
      }
    }
    return next;
  }

  function applySet(path: string, data: Record<string, unknown>, merge: boolean) {
    store.set(path, resolveData(data, store.get(path), merge));
  }

  function snapshot(path: string) {
    const exists = store.has(path);
    return {
      exists,
      id: path.split('/').pop() ?? path,
      ref: docRef(path),
      data: () => store.get(path),
    };
  }

  function docRef(path: string): any {
    return {
      _path: path,
      id: path.split('/').pop() ?? path,
      get: async () => snapshot(path),
      set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) =>
        applySet(path, data, !!opts?.merge),
      update: async (data: Record<string, unknown>) => applySet(path, data, true),
      delete: async () => {
        store.delete(path);
      },
      collection: (name: string) => collectionRef(`${path}/${name}`),
    };
  }

  function queryDocs(
    path: string,
    filters: Array<{ field: string; value: unknown }>,
    limitN: number | null,
  ) {
    const prefix = `${path}/`;
    const docs: any[] = [];
    for (const [p, data] of store.entries()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) continue;
      if (filters.every(({ field, value }) => data[field] === value)) {
        docs.push({ id: rest, ref: docRef(p), data: () => data });
      }
    }
    const limited = limitN ? docs.slice(0, limitN) : docs;
    return { docs: limited, empty: limited.length === 0 };
  }

  function makeQuery(
    path: string,
    filters: Array<{ field: string; value: unknown }>,
    limitN: number | null,
  ): any {
    return {
      where: (field: string, _op: string, value: unknown) =>
        makeQuery(path, [...filters, { field, value }], limitN),
      limit: (n: number) => makeQuery(path, filters, n),
      get: async () => queryDocs(path, filters, limitN),
    };
  }

  function collectionRef(path: string): any {
    return {
      _path: path,
      doc: (id: string) => docRef(`${path}/${id}`),
      where: (field: string, op: string, value: unknown) =>
        makeQuery(path, [{ field, value }], null),
      get: async () => queryDocs(path, [], null),
    };
  }

  return {
    collection: (name: string) => collectionRef(name),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
          ops.push(() => applySet(ref._path, data, !!opts?.merge)),
        update: (ref: any, data: Record<string, unknown>) =>
          ops.push(() => applySet(ref._path, data, true)),
        delete: (ref: any) =>
          ops.push(() => {
            store.delete(ref._path);
          }),
        commit: async () => {
          ops.forEach((op) => op());
        },
      };
    },
    runTransaction: async (fn: (tx: any) => Promise<unknown>) =>
      fn({
        get: async (ref: any) => snapshot(ref._path),
        set: (ref: any, data: Record<string, unknown>, opts?: { merge?: boolean }) =>
          applySet(ref._path, data, !!opts?.merge),
        update: (ref: any, data: Record<string, unknown>) =>
          applySet(ref._path, data, true),
        delete: (ref: any) => {
          store.delete(ref._path);
        },
      }),
  };
}

vi.mock('./firebase-admin', () => ({
  db: createFakeFirestore(mocks.store),
  authAdmin: { verifyIdToken: mocks.verifyIdToken },
  messaging: { unsubscribeFromTopic: mocks.unsubscribeFromTopic },
}));

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    serverTimestamp: () => ({ __serverTimestamp: true }),
    arrayUnion: (...values: unknown[]) => ({ __arrayUnion: values }),
    arrayRemove: (...values: unknown[]) => ({ __arrayRemove: values }),
    delete: () => ({ __fieldDelete: true }),
  },
  Timestamp: {
    fromMillis: (ms: number) => ({
      toMillis: () => ms,
      toDate: () => new Date(ms),
    }),
  },
}));

// 本人キーまわりの純粋関数だけ実物と同じ実装で差し替える
// （event-coupon 本体は依存が大きいため読み込まない）。
vi.mock('./event-coupon', async () => {
  const { createHash } = await import('node:crypto');
  return {
    claimIdFor: (memberId: string, couponId: string) => `${memberId}_${couponId}`,
    memberIdForDevice: (deviceUid: string) =>
      createHash('sha256').update(`device:${deviceUid.trim()}`).digest('hex'),
  };
});
vi.mock('./portal-link', () => ({
  removeUnifiedPortalTiles: vi.fn(async () => {}),
}));

const {
  AUTHENTICATOR_COLLECTION,
  confirmLink,
  createPendingLink,
  deleteLinksByUid,
  findActiveLinkByUid,
  findPendingLinkByUid,
  getVerifiedIdentity,
  retargetLink,
  transferMemberData,
  verifyRecoveryCode,
} = await import('./authenticator');
const { totp } = await import('./totp');
const { memberIdForDevice } = await import('./event-coupon');

const UID_OLD = 'uid-old-device';
const UID_NEW = 'uid-new-device';
const MEMBER_OLD = memberIdForDevice(UID_OLD);
const MEMBER_NEW = memberIdForDevice(UID_NEW);
const EVENT_ID = 'event-1';

function linkPath(recoveryId: string) {
  return `${AUTHENTICATOR_COLLECTION}/${recoveryId}`;
}

async function startAndConfirm(uid: string): Promise<{ recoveryId: string; seedBase32: string }> {
  const { recoveryId, seedBase32 } = await createPendingLink(uid);
  const pending = await findPendingLinkByUid(uid);
  expect(pending).not.toBeNull();
  const result = await confirmLink(pending!, totp(seedBase32, Date.now()), {
    memberId: memberIdForDevice(uid),
  });
  expect(result.ok).toBe(true);
  return { recoveryId, seedBase32 };
}

beforeEach(() => {
  mocks.store.clear();
  mocks.verifyIdToken.mockReset();
  mocks.unsubscribeFromTopic.mockClear();
});

describe('getVerifiedIdentity', () => {
  it('IDトークンから uid と memberId（uid のハッシュ）を導く', async () => {
    mocks.verifyIdToken.mockResolvedValue({ uid: UID_OLD });
    const identity = await getVerifiedIdentity(
      new Request('http://localhost', { headers: { Authorization: 'Bearer token' } }),
    );
    expect(identity).toEqual({ uid: UID_OLD, memberId: MEMBER_OLD });
  });

  it('トークンが無ければ null', async () => {
    expect(await getVerifiedIdentity(new Request('http://localhost'))).toBeNull();
  });
});

describe('連携の開始と確定', () => {
  it('開始で pending が作られ、確定で active + memberId が記録される', async () => {
    const { recoveryId } = await startAndConfirm(UID_OLD);
    const doc = mocks.store.get(linkPath(recoveryId));
    expect(doc?.status).toBe('active');
    expect(doc?.memberId).toBe(MEMBER_OLD);
    expect(doc?.customerUid).toBe(UID_OLD);
    const active = await findActiveLinkByUid(UID_OLD);
    expect(active?.recoveryId).toBe(recoveryId);
  });

  it('開始し直すと pending は作り直される（古い pending は消える）', async () => {
    const first = await createPendingLink(UID_OLD);
    const second = await createPendingLink(UID_OLD);
    expect(mocks.store.has(linkPath(first.recoveryId))).toBe(false);
    expect(mocks.store.has(linkPath(second.recoveryId))).toBe(true);
  });

  it('間違ったコードは invalid で、失敗回数が数えられる', async () => {
    const { seedBase32 } = await createPendingLink(UID_OLD);
    const pending = await findPendingLinkByUid(UID_OLD);
    const result = await confirmLink(pending!, '000000' === totp(seedBase32, Date.now()) ? '111111' : '000000', {
      memberId: MEMBER_OLD,
    });
    expect(result).toEqual({ ok: false, reason: 'invalid' });
    const doc = mocks.store.get(linkPath(pending!.recoveryId));
    expect(doc?.failedAttempts).toBe(1);
    expect(doc?.status).toBe('pending');
  });

  it('5回失敗で30分ロックされ、ロック中は正しいコードでも locked', async () => {
    const { recoveryId, seedBase32 } = await createPendingLink(UID_OLD);
    const pending = await findPendingLinkByUid(UID_OLD);
    const wrong = totp(seedBase32, Date.now()) === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      await confirmLink(pending!, wrong, { memberId: MEMBER_OLD });
    }
    const doc = mocks.store.get(linkPath(recoveryId));
    expect(doc?.failedAttempts).toBe(0); // ロック時にカウンタはリセット
    const locked = await confirmLink(pending!, totp(seedBase32, Date.now()), {
      memberId: MEMBER_OLD,
    });
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.reason).toBe('locked');
  });

  it('成功したコードの使い回しは replay として失敗に数える', async () => {
    const { recoveryId, seedBase32 } = await startAndConfirm(UID_OLD);
    const code = totp(seedBase32, Date.now());
    const { result } = await verifyRecoveryCode(recoveryId, code);
    expect(result).toEqual({ ok: false, reason: 'replay' });
  });
});

describe('verifyRecoveryCode / retargetLink / deleteLinksByUid', () => {
  it('pending の連携では復旧できない（not_found に倒す）', async () => {
    const { recoveryId, seedBase32 } = await createPendingLink(UID_OLD);
    const { result, link } = await verifyRecoveryCode(recoveryId, totp(seedBase32, Date.now()));
    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(link).toBeNull();
  });

  it('存在しない復旧IDは not_found', async () => {
    const { result, link } = await verifyRecoveryCode('8KQ3Z9W4MD', '123456');
    expect(result).toEqual({ ok: false, reason: 'not_found' });
    expect(link).toBeNull();
  });

  it('active な連携は表示形式（小文字・ハイフン）の復旧IDでも検証できる', async () => {
    const { recoveryId, seedBase32 } = await startAndConfirm(UID_OLD);
    const display = `${recoveryId.slice(0, 5).toLowerCase()}-${recoveryId.slice(5).toLowerCase()}`;
    // 確定で使ったコードは使用済みステップになるため、復旧には次の
    // ステップのコードを使う（±1ステップの許容範囲内・リプレイではない）
    const nextCode = totp(seedBase32, Date.now() + 30_000);
    const { result, link } = await verifyRecoveryCode(display, nextCode);
    expect(result.ok).toBe(true);
    expect(link?.memberId).toBe(MEMBER_OLD);
  });

  it('retargetLink で所有者が新しい端末へ移る', async () => {
    const { recoveryId } = await startAndConfirm(UID_OLD);
    const active = await findActiveLinkByUid(UID_OLD);
    await retargetLink(active!, { uid: UID_NEW, memberId: MEMBER_NEW });
    expect(await findActiveLinkByUid(UID_OLD)).toBeNull();
    const moved = await findActiveLinkByUid(UID_NEW);
    expect(moved?.recoveryId).toBe(recoveryId);
    expect(moved?.memberId).toBe(MEMBER_NEW);
  });

  it('deleteLinksByUid で pending / active の両方が消える', async () => {
    await startAndConfirm(UID_OLD);
    const deleted = await deleteLinksByUid(UID_OLD);
    expect(deleted).toBe(1);
    expect(await findActiveLinkByUid(UID_OLD)).toBeNull();
  });
});

// ─── 引き継ぎの付け替え ───

function seedEventData() {
  const s = mocks.store;
  const ev = `events/${EVENT_ID}`;
  // 参加先の逆引き
  s.set(`portalMembers/${MEMBER_OLD}`, { eventIds: [EVENT_ID], updatedAt: new Date() });
  s.set(`portalProfiles/${MEMBER_OLD}`, {
    name: '旧端末の名前',
    iconUrl: '',
    designId: 'simple',
    themeColor: null,
    mutedEventIds: [],
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
  // members / subscribers
  s.set(`${ev}/members/${MEMBER_OLD}`, {
    authMethod: 'device',
    deviceUid: UID_OLD,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    lastRegisteredAt: new Date('2026-12-01T00:00:00Z'),
  });
  s.set(`${ev}/subscribers/${MEMBER_OLD}`, {
    memberId: MEMBER_OLD,
    fcmToken: 'old-token',
    lang: 'en',
    registeredDate: '2026-12-01',
    admissionQrContent: 'qr-content',
  });
  // クーポン: 旧のみ取得 / 旧のみ消込済み
  s.set(`${ev}/claims/${MEMBER_OLD}_coupon-a`, {
    memberId: MEMBER_OLD,
    couponId: 'coupon-a',
    exhibitorId: 'ex-1',
    status: 'claimed',
    claimedAt: new Date('2026-12-02T00:00:00Z'),
  });
  s.set(`${ev}/claims/${MEMBER_OLD}_coupon-b`, {
    memberId: MEMBER_OLD,
    couponId: 'coupon-b',
    exhibitorId: 'ex-1',
    status: 'redeemed',
    claimedAt: new Date('2026-12-02T00:00:00Z'),
    redeemedAt: new Date('2026-12-03T00:00:00Z'),
    redeemedBy: 'ex-1',
  });
  s.set(`${ev}/redemptions/${MEMBER_OLD}_coupon-b`, {
    claimId: `${MEMBER_OLD}_coupon-b`,
    couponId: 'coupon-b',
    exhibitorId: 'ex-1',
    memberId: MEMBER_OLD,
    redeemedBy: 'ex-1',
    redeemedAt: new Date('2026-12-03T00:00:00Z'),
  });
}

describe('transferMemberData', () => {
  it('旧端末のデータを新端末へ移動する（コピーではない）', async () => {
    seedEventData();
    const { transferredEventIds } = await transferMemberData(
      { uid: UID_OLD, memberId: MEMBER_OLD },
      { uid: UID_NEW, memberId: MEMBER_NEW },
    );
    expect(transferredEventIds).toEqual([EVENT_ID]);
    const s = mocks.store;
    const ev = `events/${EVENT_ID}`;

    // members: 移動し、deviceUid は新しい端末のものになる
    expect(s.has(`${ev}/members/${MEMBER_OLD}`)).toBe(false);
    expect(s.get(`${ev}/members/${MEMBER_NEW}`)?.deviceUid).toBe(UID_NEW);

    // subscribers: 移動しない（旧は削除、新は作らない）
    expect(s.has(`${ev}/subscribers/${MEMBER_OLD}`)).toBe(false);
    expect(s.has(`${ev}/subscribers/${MEMBER_NEW}`)).toBe(false);
    // 旧トークンはトピックから外される
    expect(mocks.unsubscribeFromTopic).toHaveBeenCalledWith(['old-token'], expect.any(String));

    // claims / redemptions: 新しい本人キーの ID へ移動
    expect(s.has(`${ev}/claims/${MEMBER_OLD}_coupon-a`)).toBe(false);
    expect(s.get(`${ev}/claims/${MEMBER_NEW}_coupon-a`)?.status).toBe('claimed');
    expect(s.get(`${ev}/claims/${MEMBER_NEW}_coupon-b`)?.status).toBe('redeemed');
    expect(s.has(`${ev}/redemptions/${MEMBER_OLD}_coupon-b`)).toBe(false);
    expect(s.get(`${ev}/redemptions/${MEMBER_NEW}_coupon-b`)?.memberId).toBe(MEMBER_NEW);


    // 共通ポータルの旧タイル削除が呼ばれる
    const { removeUnifiedPortalTiles } = await import('./portal-link');
    expect(removeUnifiedPortalTiles).toHaveBeenCalledWith([MEMBER_OLD], EVENT_ID);

    // ポータル: 参加先とプロフィールが移る
    expect(s.has(`portalMembers/${MEMBER_OLD}`)).toBe(false);
    expect(s.get(`portalMembers/${MEMBER_NEW}`)?.eventIds).toEqual([EVENT_ID]);
    expect(s.has(`portalProfiles/${MEMBER_OLD}`)).toBe(false);
    expect(s.get(`portalProfiles/${MEMBER_NEW}`)?.name).toBe('旧端末の名前');
  });

  it('新端末に既存データがある場合はマージする（消込済みが勝ち、取得日時は古い方）', async () => {
    seedEventData();
    const s = mocks.store;
    const ev = `events/${EVENT_ID}`;
    // 新端末: 先に登録して同じクーポンを取得済み（未消込・取得は旧より後）
    s.set(`${ev}/members/${MEMBER_NEW}`, {
      authMethod: 'device',
      deviceUid: UID_NEW,
      createdAt: new Date('2026-12-05T00:00:00Z'),
      lastRegisteredAt: new Date('2026-12-05T00:00:00Z'),
    });
    s.set(`${ev}/claims/${MEMBER_NEW}_coupon-b`, {
      memberId: MEMBER_NEW,
      couponId: 'coupon-b',
      exhibitorId: 'ex-1',
      status: 'claimed',
      claimedAt: new Date('2026-12-06T00:00:00Z'),
    });

    await transferMemberData(
      { uid: UID_OLD, memberId: MEMBER_OLD },
      { uid: UID_NEW, memberId: MEMBER_NEW },
    );

    // members は新側が残り、登録日時は古い方（旧側）を引き継ぐ
    const member = s.get(`${ev}/members/${MEMBER_NEW}`);
    expect(member?.deviceUid).toBe(UID_NEW);
    expect((member?.createdAt as Date).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(s.has(`${ev}/members/${MEMBER_OLD}`)).toBe(false);

    // coupon-b は消込済み（旧側）が勝ち、取得日時は古い方（旧側）
    const claim = s.get(`${ev}/claims/${MEMBER_NEW}_coupon-b`);
    expect(claim?.status).toBe('redeemed');
    expect((claim?.claimedAt as Date).toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(claim?.redeemedBy).toBe('ex-1');
    // 消込記録は旧側のものが新しい本人キーへ移る
    expect(s.get(`${ev}/redemptions/${MEMBER_NEW}_coupon-b`)?.memberId).toBe(MEMBER_NEW);

  });

  it('参加先の逆引きに無いイベントは対象にならない', async () => {
    seedEventData();
    const s = mocks.store;
    // event-9 には旧データがあるが、portalMembers の逆引きに載っていない
    s.set(`events/event-9/members/${MEMBER_OLD}`, {
      authMethod: 'device',
      deviceUid: UID_OLD,
      createdAt: 1000,
      lastRegisteredAt: 1000,
    });
    const { transferredEventIds } = await transferMemberData(
      { uid: UID_OLD, memberId: MEMBER_OLD },
      { uid: UID_NEW, memberId: MEMBER_NEW },
    );
    expect(transferredEventIds).not.toContain('event-9');
    expect(s.has(`events/event-9/members/${MEMBER_OLD}`)).toBe(true);
  });

  it('同じ本人キー同士では何もしない', async () => {
    seedEventData();
    const { transferredEventIds } = await transferMemberData(
      { uid: UID_OLD, memberId: MEMBER_OLD },
      { uid: UID_OLD, memberId: MEMBER_OLD },
    );
    expect(transferredEventIds).toEqual([]);
    expect(mocks.store.has(`events/${EVENT_ID}/members/${MEMBER_OLD}`)).toBe(true);
  });
});
