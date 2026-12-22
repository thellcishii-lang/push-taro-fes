// lib/portal-link.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./firebase-admin', () => ({
  db: {},
  authAdmin: {},
  messaging: {},
}));

import {
  buildPortalRemoveBody,
  buildPortalUpsertBody,
  isUnifiedPortalLinkEnabled,
  portalLinkSecret,
  removeUnifiedPortalTile,
  removeUnifiedPortalTiles,
  upsertUnifiedPortalTile,
} from './portal-link';
import {
  buildUnifiedPortalSessionUrl,
  isParticipationAddedToPortal,
  memberIdForDeviceInBrowser,
  parsePortalBadgeSnapshot,
  shouldSendPortalBadgeSync,
} from './portal-link-shared';
import { memberIdForDevice } from './event-coupon';

const DESTINATION = {
  destinationId: 'event-1',
  name: 'サンプルフェス',
  iconUrl: '',
  themeColor: null,
  url: 'https://push-taro-fes.example/e/event-1',
  unreadCount: 3,
  couponCount: 2,
};

describe('portalLinkSecret / isUnifiedPortalLinkEnabled', () => {
  it('未設定なら無効', () => {
    expect(portalLinkSecret({})).toBe('');
    expect(isUnifiedPortalLinkEnabled({})).toBe(false);
  });
  it('空白だけなら無効', () => {
    expect(isUnifiedPortalLinkEnabled({ PORTAL_LINK_SECRET: '  ' })).toBe(false);
  });
  it('設定されていれば有効（前後の空白は取り除く）', () => {
    expect(portalLinkSecret({ PORTAL_LINK_SECRET: ' abc ' })).toBe('abc');
    expect(isUnifiedPortalLinkEnabled({ PORTAL_LINK_SECRET: 'abc' })).toBe(true);
  });
});

describe('buildPortalUpsertBody（本家の parseLinkRequest の形）', () => {
  it('action / product / identityKey / destination を契約どおりに組む', () => {
    expect(buildPortalUpsertBody('member-1', DESTINATION)).toEqual({
      action: 'upsert',
      product: 'fes',
      identityKey: 'member-1',
      destination: { ...DESTINATION },
    });
  });
  it('name は本家側の上限（100文字）に切り詰める', () => {
    const body = buildPortalUpsertBody('member-1', {
      ...DESTINATION,
      name: 'あ'.repeat(150),
    });
    const destination = body.destination as { name: string };
    expect(destination.name).toHaveLength(100);
  });
});

describe('buildPortalRemoveBody', () => {
  it('action / product / identityKey / destinationId を組む', () => {
    expect(buildPortalRemoveBody('member-1', 'event-1')).toEqual({
      action: 'remove',
      product: 'fes',
      identityKey: 'member-1',
      destinationId: 'event-1',
    });
  });
});

describe('buildUnifiedPortalSessionUrl', () => {
  it('本家のセッション発行へ link_product=fes と link_key を付ける', () => {
    expect(buildUnifiedPortalSessionUrl('abc123')).toBe(
      'https://push-taro.com/api/portal/session?link_product=fes&link_key=abc123',
    );
  });
  it('1タップ追加の遷移では added_destination も付ける', () => {
    expect(
      buildUnifiedPortalSessionUrl('abc123', {
        addedDestinationId: 'event-1',
      }),
    ).toBe(
      'https://push-taro.com/api/portal/session?link_product=fes&link_key=abc123&added_destination=event-1',
    );
  });
});

describe('isParticipationAddedToPortal（追加済み判定）', () => {
  it('portalAddedAt があれば追加済み', () => {
    expect(
      isParticipationAddedToPortal({
        portalAddedAt: '2026-12-22T03:00:00.000Z',
      }),
    ).toBe(true);
  });
  it('自動同期時代のバッジ控えがあれば追加済み', () => {
    expect(
      isParticipationAddedToPortal({
        portalBadgeSnapshot: { unreadCount: 0, couponCount: 0 },
      }),
    ).toBe(true);
  });
  it('控えが無ければ未追加', () => {
    expect(isParticipationAddedToPortal({})).toBe(false);
    expect(isParticipationAddedToPortal(null)).toBe(false);
    expect(isParticipationAddedToPortal(undefined)).toBe(false);
    expect(isParticipationAddedToPortal({ portalAddedAt: '  ' })).toBe(false);
    expect(
      isParticipationAddedToPortal({ portalBadgeSnapshot: { unreadCount: 0 } }),
    ).toBe(false);
  });
});

describe('memberIdForDeviceInBrowser', () => {
  it('サーバー側の memberIdForDevice と同じ値になる', async () => {
    await expect(memberIdForDeviceInBrowser('anon-uid-1')).resolves.toBe(
      memberIdForDevice('anon-uid-1'),
    );
    await expect(memberIdForDeviceInBrowser('anon-uid-2')).resolves.toBe(
      memberIdForDevice('anon-uid-2'),
    );
  });
  it('前後の空白の扱いもサーバー側と一致する', async () => {
    await expect(memberIdForDeviceInBrowser(' anon-uid-1 ')).resolves.toBe(
      memberIdForDevice(' anon-uid-1 '),
    );
  });
});

describe('parsePortalBadgeSnapshot', () => {
  it('正しい形なら読み取る', () => {
    expect(
      parsePortalBadgeSnapshot({ unreadCount: 3, couponCount: 2 }),
    ).toEqual({ unreadCount: 3, couponCount: 2 });
  });
  it('形が崩れていたら null', () => {
    expect(parsePortalBadgeSnapshot(null)).toBeNull();
    expect(parsePortalBadgeSnapshot(undefined)).toBeNull();
    expect(parsePortalBadgeSnapshot({ unreadCount: 3 })).toBeNull();
    expect(
      parsePortalBadgeSnapshot({ unreadCount: '3', couponCount: 2 }),
    ).toBeNull();
  });
});

describe('shouldSendPortalBadgeSync', () => {
  const counts = { unreadCount: 3, couponCount: 2 };
  it('force なら常に送る', () => {
    expect(shouldSendPortalBadgeSync(counts, counts, true)).toBe(true);
  });
  it('控えが無ければ送る', () => {
    expect(shouldSendPortalBadgeSync(null, counts)).toBe(true);
  });
  it('数が一致すれば送らない', () => {
    expect(shouldSendPortalBadgeSync({ ...counts }, counts)).toBe(false);
  });
  it('どちらかの数が変われば送る', () => {
    expect(
      shouldSendPortalBadgeSync({ unreadCount: 2, couponCount: 2 }, counts),
    ).toBe(true);
    expect(
      shouldSendPortalBadgeSync({ unreadCount: 3, couponCount: 1 }, counts),
    ).toBe(true);
  });
  it('数が同じでも送信日が今日でなければ送る', () => {
    expect(
      shouldSendPortalBadgeSync(
        { ...counts, syncedDate: '2026-12-20' },
        counts,
        false,
        '2026-12-21',
      ),
    ).toBe(true);
    expect(
      shouldSendPortalBadgeSync(
        { ...counts, syncedDate: '2026-12-21' },
        counts,
        false,
        '2026-12-21',
      ),
    ).toBe(false);
    // 旧控え（syncedDate なし）は送り直しになる
    expect(shouldSendPortalBadgeSync({ ...counts }, counts, false, '2026-12-21')).toBe(
      true,
    );
  });
  it('アイコンが変わったら件数が同じでも送る', () => {
    const withIcon = { ...counts, iconUrl: 'https://example.com/icon.png' };
    // 旧控え（iconUrl なし）はアイコン付きで送り直しになる
    expect(shouldSendPortalBadgeSync({ ...counts }, withIcon)).toBe(true);
    expect(
      shouldSendPortalBadgeSync(
        { ...counts, iconUrl: 'https://example.com/old.png' },
        withIcon,
      ),
    ).toBe(true);
    expect(
      shouldSendPortalBadgeSync(
        { ...counts, iconUrl: 'https://example.com/icon.png' },
        withIcon,
      ),
    ).toBe(false);
    expect(
      parsePortalBadgeSnapshot({
        unreadCount: 1,
        couponCount: 0,
        iconUrl: 'https://example.com/icon.png',
      }),
    ).toEqual({
      unreadCount: 1,
      couponCount: 0,
      iconUrl: 'https://example.com/icon.png',
    });
  });
  it('parsePortalBadgeSnapshot は syncedDate を保持する', () => {
    expect(
      parsePortalBadgeSnapshot({ unreadCount: 1, couponCount: 2, syncedDate: '2026-12-21' }),
    ).toEqual({ unreadCount: 1, couponCount: 2, syncedDate: '2026-12-21' });
    expect(
      parsePortalBadgeSnapshot({ unreadCount: 1, couponCount: 2, syncedDate: 123 }),
    ).toEqual({ unreadCount: 1, couponCount: 2 });
  });
});

describe('upsertUnifiedPortalTile / removeUnifiedPortalTile の送信', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('シークレット未設定なら送信せず false（fetch を呼ばない）', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', '');
    await expect(
      upsertUnifiedPortalTile('member-1', DESTINATION),
    ).resolves.toBe(false);
    await expect(removeUnifiedPortalTile('member-1', 'event-1')).resolves.toBe(
      false,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('upsert は本家の登録 API へ契約どおりに送る', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, memberId: 'pm_x' }),
    });
    await expect(
      upsertUnifiedPortalTile('member-1', DESTINATION),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://push-taro.com/api/portal/link');
    expect(init.method).toBe('POST');
    expect(init.headers['x-portal-secret']).toBe('test-secret');
    expect(JSON.parse(init.body)).toEqual(
      buildPortalUpsertBody('member-1', DESTINATION),
    );
  });

  it('remove は remove のボディで送る', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true, memberId: 'pm_x' }),
    });
    await expect(removeUnifiedPortalTile('member-1', 'event-1')).resolves.toBe(
      true,
    );
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual(
      buildPortalRemoveBody('member-1', 'event-1'),
    );
  });

  it('エラー応答なら false（例外にしない）', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false }),
    });
    await expect(
      upsertUnifiedPortalTile('member-1', DESTINATION),
    ).resolves.toBe(false);
  });

  it('success でない応答なら false', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: false }),
    });
    await expect(
      upsertUnifiedPortalTile('member-1', DESTINATION),
    ).resolves.toBe(false);
  });

  it('通信自体が失敗しても例外にせず false', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(
      upsertUnifiedPortalTile('member-1', DESTINATION),
    ).resolves.toBe(false);
  });

  it('removeUnifiedPortalTiles は未設定なら何もしない', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', '');
    await expect(
      removeUnifiedPortalTiles(['m1', 'm2'], 'event-1'),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removeUnifiedPortalTiles は全員分を送る', async () => {
    vi.stubEnv('PORTAL_LINK_SECRET', 'test-secret');
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    await removeUnifiedPortalTiles(['m1', 'm2', 'm3'], 'event-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
