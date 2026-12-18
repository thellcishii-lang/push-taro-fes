// lib/chat-ai-key.ts
// チャット用 AI キー（主催者の AI が問い合わせへ自動返信するための鍵）。
//
// E2 では AI編集キーの基盤が無かったため、チャット自動返信専用の
// 最小の鍵を用意した。E5 で AI編集キー（lib/event-ai-edit.ts）が
// 入り、チャットの自動返信 API は両方のキーを受け付ける
// （lib/event-auth.ts の requireOrganizerAiKey）。発行済みの
// チャット用キーはそのまま使えるため、この基盤は残す:
// - 主催者が管理画面（チャット設定）で発行する。鍵は発行時に1回だけ
//   表示され、保存するのは SHA-256 ハッシュだけ（平文は残さない）。
// - 鍵の形は `ptc_<keyId>.<secret>`。keyId でドキュメントを引き、
//   secret のハッシュをタイミング安全に比べる。
// - 失効（revokedAt）した鍵は通さない。キー単位のレート制限つき。
// - AI 向け API は X-AI-Key ヘッダでこの鍵を受け取る
//   （requireAiChatKey が /api/ai/v1/... のガードになる）。
//
// データ配置: events/{eventId}/aiChatKeys/{keyId}
// レート制限: events/{eventId}/aiChatRateLimits/{keyId}
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { NextResponse } from 'next/server';
import { db } from './firebase-admin';
import { getEvent } from './event-store';
import type { EventConfig } from './event';
import {
  evaluateChatPostQuota,
  readChatRateState,
} from './event-chat';

export const AI_CHAT_KEYS_COLLECTION = 'aiChatKeys';
export const AI_CHAT_RATE_LIMITS_COLLECTION = 'aiChatRateLimits';
/** AI キー1本あたりの1分あたり上限（返信待ち確認の定期ポーリングを想定）。 */
export const AI_CHAT_RATE_LIMIT_PER_MINUTE = 60;
/** 鍵ラベルの最大文字数。 */
export const MAX_AI_CHAT_KEY_LABEL_LENGTH = 40;

export interface AiChatKeySummary {
  id: string;
  label: string;
  createdAt: string;
  revokedAt: string | null;
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function toIso(value: unknown): string {
  if (typeof value === 'string') return value;
  const ts = value as { toDate?: () => Date } | null;
  return ts && typeof ts.toDate === 'function'
    ? ts.toDate().toISOString()
    : '';
}

function keysRef(eventId: string) {
  return db
    .collection('events')
    .doc(eventId)
    .collection(AI_CHAT_KEYS_COLLECTION);
}

/** 鍵ラベルの保存時検証（純粋関数）。未指定は空文字。 */
export function normalizeAiChatKeyLabel(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('キーの名前の形式が不正です');
  }
  const label = input.trim();
  if (label.length > MAX_AI_CHAT_KEY_LABEL_LENGTH) {
    throw new Error(
      `キーの名前は${MAX_AI_CHAT_KEY_LABEL_LENGTH}文字以内で入力してください`,
    );
  }
  return label;
}

/**
 * 鍵文字列 `ptc_<keyId>.<secret>` を分解する（純粋関数）。
 * 形が合わなければ null。
 */
export function parseAiChatKey(
  presented: unknown,
): { keyId: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const match = /^ptc_([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(
    presented.trim(),
  );
  if (!match) return null;
  return { keyId: match[1], secret: match[2] };
}

/** ハッシュ同士のタイミング安全な比較（純粋関数）。 */
export function aiChatSecretMatches(
  presentedSecret: string,
  storedHash: unknown,
): boolean {
  if (typeof storedHash !== 'string' || !storedHash) return false;
  const presentedHash = Buffer.from(hashSecret(presentedSecret), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (presentedHash.length !== expected.length) return false;
  return timingSafeEqual(presentedHash, expected);
}

/** 鍵を発行する。平文の鍵はこの戻り値で1回だけ返す。 */
export async function issueAiChatKey(
  eventId: string,
  label: string,
): Promise<{ key: string; summary: AiChatKeySummary }> {
  const ref = keysRef(eventId).doc();
  const secret = randomBytes(24).toString('base64url');
  await ref.set({
    label,
    hash: hashSecret(secret),
    createdAt: FieldValue.serverTimestamp(),
    revokedAt: null,
  });
  const snap = await ref.get();
  return {
    key: `ptc_${ref.id}.${secret}`,
    summary: {
      id: ref.id,
      label,
      createdAt: toIso(snap.data()?.createdAt),
      revokedAt: null,
    },
  };
}

/** 鍵の一覧（ハッシュは出さない）。 */
export async function listAiChatKeys(
  eventId: string,
): Promise<AiChatKeySummary[]> {
  const snap = await keysRef(eventId).get();
  return snap.docs
    .map((doc) => {
      const data = doc.data() ?? {};
      return {
        id: doc.id,
        label: typeof data.label === 'string' ? data.label : '',
        createdAt: toIso(data.createdAt),
        revokedAt: toIso(data.revokedAt) || null,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** 鍵を失効させる。対象が無ければ false。 */
export async function revokeAiChatKey(
  eventId: string,
  keyId: string,
): Promise<boolean> {
  const ref = keysRef(eventId).doc(keyId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.update({ revokedAt: FieldValue.serverTimestamp() });
  return true;
}

export type VerifyAiChatKeyResult =
  | { ok: true; keyId: string; label: string }
  | { ok: false; reason: 'missing' | 'invalid' | 'revoked' };

/** 提示された鍵をイベントの鍵と照合する。 */
export async function verifyAiChatKey(
  eventId: string,
  presented: string | null,
): Promise<VerifyAiChatKeyResult> {
  const parsed = parseAiChatKey(presented);
  if (!parsed) return { ok: false, reason: presented ? 'invalid' : 'missing' };
  const snap = await keysRef(eventId).doc(parsed.keyId).get();
  if (!snap.exists) return { ok: false, reason: 'invalid' };
  const data = snap.data() ?? {};
  if (data.revokedAt) return { ok: false, reason: 'revoked' };
  if (!aiChatSecretMatches(parsed.secret, data.hash)) {
    return { ok: false, reason: 'invalid' };
  }
  return {
    ok: true,
    keyId: parsed.keyId,
    label: typeof data.label === 'string' ? data.label : '',
  };
}

/** キー単位のレート制限を消費する。 */
export async function consumeAiChatQuota(
  eventId: string,
  keyId: string,
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const ref = db
    .collection('events')
    .doc(eventId)
    .collection(AI_CHAT_RATE_LIMITS_COLLECTION)
    .doc(keyId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const result = evaluateChatPostQuota(
      readChatRateState(snap.data()),
      Date.now(),
      AI_CHAT_RATE_LIMIT_PER_MINUTE,
    );
    if (!result.allowed) return result;
    tx.set(ref, {
      windowStartMs: result.next.windowStartMs,
      count: result.next.count,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { allowed: true as const };
  });
}

/**
 * AI 向け API のガード。X-AI-Key をイベントのチャット用 AI キーと
 * 照合し、キー単位のレート制限を通す。エラーメッセージは、AI が
 * 読み直して主催者に伝えられるよう文章で返す（初詣の AI編集キー
 * ガードと同じ作法）。
 */
export async function requireAiChatKey(
  request: Request,
  eventId: string,
): Promise<
  | { event: EventConfig; keyId: string; keyLabel: string }
  | { error: NextResponse }
> {
  const event = await getEvent(eventId);
  if (!event) {
    return {
      error: NextResponse.json(
        {
          error:
            'イベントが見つかりません。イベントIDを確認してください。',
        },
        { status: 404 },
      ),
    };
  }
  const verified = await verifyAiChatKey(
    eventId,
    request.headers.get('X-AI-Key'),
  );
  if (!verified.ok) {
    return {
      error: NextResponse.json(
        {
          error:
            'AIキーが正しくありません。キーが失効している可能性があるため、主催者に管理画面（チャット設定）でキーの状態を確認してもらってください。',
        },
        { status: 401 },
      ),
    };
  }
  const quota = await consumeAiChatQuota(eventId, verified.keyId);
  if (!quota.allowed) {
    return {
      error: NextResponse.json(
        {
          error: 'アクセスが続いています。少し待ってから試してください。',
          retryAfterSeconds: quota.retryAfterSeconds,
        },
        { status: 429 },
      ),
    };
  }
  return { event, keyId: verified.keyId, keyLabel: verified.label };
}
