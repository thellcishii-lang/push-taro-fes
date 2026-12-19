// lib/event-auth-ai-edit.test.ts
// AI編集キーと主催者AIキーのガード:
// - イベントなし=404、キー不一致・他キー（ptc_/pte_）=401
// - パスワード変更未完了=403、レート制限=429
// - チャット自動返信用ガードは pta_ と ptc_ の両方を受け付け、
//   pte_ はどちらでも通らない（キー分離）
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  findOrganizerByOwnerUid: vi.fn(),
  shouldBlockForPasswordChange: vi.fn(),
  verifyAiEditKey: vi.fn(),
  consumeAiEditQuota: vi.fn(),
  requireAiChatKey: vi.fn(),
}));

vi.mock('./firebase-admin', () => ({
  authAdmin: { verifyIdToken: vi.fn() },
  db: {},
}));
vi.mock('./exhibitor-access', () => ({
  exhibitorSessionUid: (eventId: string, exhibitorId: string) =>
    `exhibitor:${eventId}:${exhibitorId}`,
}));
vi.mock('./event-store', () => ({ getEvent: mocks.getEvent }));
vi.mock('./organizers', () => ({
  findOrganizerByOwnerUid: mocks.findOrganizerByOwnerUid,
  shouldBlockForPasswordChange: mocks.shouldBlockForPasswordChange,
}));
vi.mock('./event-coupon', () => ({ getExhibitor: vi.fn() }));
vi.mock('./exhibitor-ai-key', () => ({
  consumeExhibitorAiKeyQuota: vi.fn(),
  findExhibitorAiKey: vi.fn(),
}));
vi.mock('./event-ai-edit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./event-ai-edit')>();
  return {
    ...actual,
    verifyAiEditKey: mocks.verifyAiEditKey,
    consumeAiEditQuota: mocks.consumeAiEditQuota,
  };
});
vi.mock('./chat-ai-key', () => ({
  requireAiChatKey: mocks.requireAiChatKey,
}));

import { requireAiEditKey, requireOrganizerAiKey } from './event-auth';

const EVENT_ID = 'event-1';
const AI_EDIT_KEY = 'pta_key12345.secret-secret-secret';
const CHAT_KEY = 'ptc_key12345.secret-secret-secret';
const EXHIBITOR_KEY = 'pte_event-1.key12345.secret-secret-secret';

function requestWithKey(key: string | null) {
  return new Request('http://localhost/api/ai/v1/events/event-1', {
    headers: key ? { 'X-AI-Key': key } : {},
  });
}

function event() {
  return {
    id: EVENT_ID,
    name: 'テスト展示会',
    ownerUid: 'owner-1',
    finalizedAt: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getEvent.mockResolvedValue(event());
  mocks.findOrganizerByOwnerUid.mockResolvedValue(null);
  mocks.shouldBlockForPasswordChange.mockImplementation(
    (organizer: { mustChangePassword?: boolean } | null) =>
      organizer?.mustChangePassword === true,
  );
  mocks.verifyAiEditKey.mockImplementation(
    async (_eventId: string, presented: string | null) => {
      if (presented === AI_EDIT_KEY) {
        return { ok: true, keyId: 'key12345', label: '自分のAI' };
      }
      if (presented?.startsWith('pta_')) {
        return { ok: false, reason: 'revoked' };
      }
      return { ok: false, reason: presented ? 'invalid' : 'missing' };
    },
  );
  mocks.consumeAiEditQuota.mockResolvedValue({ allowed: true });
  mocks.requireAiChatKey.mockImplementation(
    async (request: Request) => {
      if (request.headers.get('X-AI-Key') === CHAT_KEY) {
        return { keyId: 'chat-key', keyLabel: '自動返信AI', event: event() };
      }
      return {
        error: NextResponse.json(
          { error: 'チャット用キーが正しくありません' },
          { status: 401 },
        ),
      };
    },
  );
});

describe('requireAiEditKey', () => {
  it('正しいAI編集キーで通し、レート制限を消費する', async () => {
    const guard = await requireAiEditKey(requestWithKey(AI_EDIT_KEY), EVENT_ID);
    expect('error' in guard).toBe(false);
    if ('error' in guard) throw new Error('success expected');
    expect(guard.keyId).toBe('key12345');
    expect(guard.keyLabel).toBe('自分のAI');
    expect(mocks.consumeAiEditQuota).toHaveBeenCalledWith(EVENT_ID, 'key12345');
  });

  it('イベントが無ければ404で、キー照合まで進まない', async () => {
    mocks.getEvent.mockResolvedValue(null);
    const guard = await requireAiEditKey(requestWithKey(AI_EDIT_KEY), EVENT_ID);
    expect('error' in guard).toBe(true);
    if (!('error' in guard)) throw new Error('error expected');
    expect(guard.error.status).toBe(404);
    expect(mocks.verifyAiEditKey).not.toHaveBeenCalled();
  });

  it('チャット用キーと自分専用キーはAI編集APIを通らない', async () => {
    for (const key of [CHAT_KEY, EXHIBITOR_KEY, null]) {
      const guard = await requireAiEditKey(requestWithKey(key), EVENT_ID);
      expect('error' in guard).toBe(true);
      if (!('error' in guard)) throw new Error('error expected');
      expect(guard.error.status).toBe(401);
    }
    expect(mocks.consumeAiEditQuota).not.toHaveBeenCalled();
  });

  it('パスワード変更未完了なら403で止める', async () => {
    mocks.findOrganizerByOwnerUid.mockResolvedValue({
      mustChangePassword: true,
    });
    const guard = await requireAiEditKey(requestWithKey(AI_EDIT_KEY), EVENT_ID);
    expect('error' in guard).toBe(true);
    if (!('error' in guard)) throw new Error('error expected');
    expect(guard.error.status).toBe(403);
    expect(mocks.consumeAiEditQuota).not.toHaveBeenCalled();
  });

  it('レート制限を超えたら429とretryAfterSecondsを返す', async () => {
    mocks.consumeAiEditQuota.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 42,
    });
    const guard = await requireAiEditKey(requestWithKey(AI_EDIT_KEY), EVENT_ID);
    expect('error' in guard).toBe(true);
    if (!('error' in guard)) throw new Error('error expected');
    expect(guard.error.status).toBe(429);
    const body = await guard.error.json();
    expect(body.retryAfterSeconds).toBe(42);
  });
});

describe('requireOrganizerAiKey', () => {
  it('AI編集キーは ai-edit として通す', async () => {
    const guard = await requireOrganizerAiKey(
      requestWithKey(AI_EDIT_KEY),
      EVENT_ID,
    );
    expect('error' in guard).toBe(false);
    if ('error' in guard) throw new Error('success expected');
    expect(guard.keyKind).toBe('ai-edit');
    expect(mocks.requireAiChatKey).not.toHaveBeenCalled();
  });

  it('発行済みのチャット用キーは chat として通す', async () => {
    const guard = await requireOrganizerAiKey(
      requestWithKey(CHAT_KEY),
      EVENT_ID,
    );
    expect('error' in guard).toBe(false);
    if ('error' in guard) throw new Error('success expected');
    expect(guard.keyKind).toBe('chat');
    expect(guard.keyId).toBe('chat-key');
    expect(mocks.verifyAiEditKey).not.toHaveBeenCalled();
  });

  it('自分専用キーは主催者AIガードを通らない', async () => {
    const guard = await requireOrganizerAiKey(
      requestWithKey(EXHIBITOR_KEY),
      EVENT_ID,
    );
    expect('error' in guard).toBe(true);
    if (!('error' in guard)) throw new Error('error expected');
    expect(guard.error.status).toBe(401);
    expect(mocks.requireAiChatKey).toHaveBeenCalled();
    expect(mocks.verifyAiEditKey).not.toHaveBeenCalled();
  });
});
