// app/api/events/[eventId]/chat/open/[roomId]/route.test.ts
// オープンチャット取得: ブロック関係の相手の発言は出さない
// （どちらがブロックしていても互いに見えない）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);

const mocks = vi.hoisted(() => ({
  memberIdFromRequest: vi.fn(),
  getEvent: vi.fn(),
  getExhibitor: vi.fn(),
  getExhibitorChatActive: vi.fn(),
  listOpenChatMessages: vi.fn(),
  getMemberFriendStates: vi.fn(),
  getMemberFriendAcceptRequestsMap: vi.fn(),
  listBlockedOtherMemberIds: vi.fn(),
  resolveMemberDisplayNames: vi.fn(async () => new Map<string, string>()),
}));

vi.mock('@/lib/firebase-admin', () => ({ db: {} }));
vi.mock('@/lib/event-member-auth', () => ({
  memberIdFromRequest: mocks.memberIdFromRequest,
}));
vi.mock('@/lib/event-store', () => ({ getEvent: mocks.getEvent }));
vi.mock('@/lib/event-coupon', () => ({ getExhibitor: mocks.getExhibitor }));
vi.mock('@/lib/event-chat', () => ({
  SITE_OPEN_ROOM_ID: 'site',
  normalizeChatMessageInput: vi.fn(),
  normalizeChatName: vi.fn(),
  shopOpenChatAvailable: () => false,
  parseChatImageUrl: (value: unknown) =>
    typeof value === 'string' && value ? value : null,
  parseChatTranslations: () => ({}),
}));
vi.mock('@/lib/event-chat-store', () => ({
  consumeChatPostQuota: vi.fn(),
  getChatProfileIconUrl: vi.fn(),
  getExhibitorChatActive: mocks.getExhibitorChatActive,
  listOpenChatMessages: mocks.listOpenChatMessages,
  postOpenChatMessage: vi.fn(),
}));
vi.mock('@/lib/member-friend-store', () => ({
  getMemberFriendAcceptRequestsMap: mocks.getMemberFriendAcceptRequestsMap,
  getMemberFriendStates: mocks.getMemberFriendStates,
  listBlockedOtherMemberIds: mocks.listBlockedOtherMemberIds,
}));
vi.mock('@/lib/member-display-name', () => ({
  recordMemberDisplayName: vi.fn(async () => {}),
  resolveMemberDisplayNames: mocks.resolveMemberDisplayNames,
}));

import { GET } from './route';

function message(id: string, memberId: string, text: string) {
  return {
    id,
    roomId: 'site',
    memberId,
    name: `${id}さん`,
    posterIconUrl: null,
    text,
    imageUrl: null,
    translations: {},
    hidden: false,
    createdAt: '2027-01-01T00:00:00.000Z',
  };
}

function getRequest() {
  return new Request(
    'http://localhost/api/events/event-1/chat/open/site',
  );
}

const params = { params: Promise.resolve({ eventId: 'event-1', roomId: 'site' }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getEvent.mockResolvedValue({
    id: 'event-1',
    chat: {
      enabled: true,
      openEnabled: true,
      shopMode: 'free',
      shopOpenEnabled: true,
    },
  });
  mocks.getExhibitor.mockResolvedValue(null);
  mocks.getExhibitorChatActive.mockResolvedValue(false);
  mocks.listOpenChatMessages.mockResolvedValue([
    message('m-b', B, 'Bの発言'),
    message('m-c', C, 'Cの発言'),
    message('m-a', A, 'Aの発言'),
  ]);
  mocks.getMemberFriendStates.mockResolvedValue(new Map());
  mocks.getMemberFriendAcceptRequestsMap.mockResolvedValue(
    new Map([
      [B, true],
      [C, true],
    ]),
  );
  mocks.listBlockedOtherMemberIds.mockResolvedValue(new Set());
});

describe('GET /api/events/[eventId]/chat/open/[roomId]', () => {
  it('名前変更は過去の発言の表示名にも反映される', async () => {
    mocks.memberIdFromRequest.mockResolvedValue({ memberId: A });
    mocks.resolveMemberDisplayNames.mockResolvedValue(
      new Map([[B, '新しい名前']]),
    );
    const response = await GET(getRequest(), params);
    expect(response.status).toBe(200);
    const data = await response.json();
    const fromB = data.messages.find((m: { id: string }) => m.id === 'm-b');
    expect(fromB.name).toBe('新しい名前');
    expect(fromB.senderName).toBe('新しい名前');
    // 正本に無い人は投稿時点の控えのまま
    const fromC = data.messages.find((m: { id: string }) => m.id === 'm-c');
    expect(fromC.name).toBe('m-cさん');
  });

  it('ブロックした相手の発言は出さない', async () => {
    mocks.memberIdFromRequest.mockResolvedValue({ memberId: A });
    mocks.listBlockedOtherMemberIds.mockResolvedValue(new Set([B]));
    const response = await GET(getRequest(), params);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.messages.map((m: { id: string }) => m.id)).toEqual([
      'm-c',
      'm-a',
    ]);
    // 申請の判定も隠れた発言には行わない
    expect(mocks.getMemberFriendStates).toHaveBeenCalledWith(A, [C, A]);
  });

  it('ブロックされた側からも相手の発言は見えない', async () => {
    // B が閲覧者で、A とブロック関係（A が B をブロックした場合も同じ集合）
    mocks.memberIdFromRequest.mockResolvedValue({ memberId: B });
    mocks.listBlockedOtherMemberIds.mockResolvedValue(new Set([A]));
    const response = await GET(getRequest(), params);
    const data = await response.json();
    expect(data.messages.map((m: { id: string }) => m.id)).toEqual([
      'm-b',
      'm-c',
    ]);
  });

  it('匿名取得では全員の発言が出る', async () => {
    mocks.memberIdFromRequest.mockResolvedValue({
      error: new Response(null, { status: 401 }),
    });
    const response = await GET(getRequest(), params);
    const data = await response.json();
    expect(data.messages).toHaveLength(3);
    expect(mocks.listBlockedOtherMemberIds).not.toHaveBeenCalled();
  });
});
