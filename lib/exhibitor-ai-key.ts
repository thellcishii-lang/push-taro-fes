// lib/exhibitor-ai-key.ts
// 出店者の「自分専用AIキー」基盤（初詣ベース移植 E3）。
//
// 仕様（2026-12-07 石井さん、初詣で確定した形）:
// - 出店者は自分の画面（消込画面の AI連携）から「AI連携URL」を
//   発行し、出てきた連携URL（キーとは別の1回限り・24時間期限の
//   トークン、lib/ai-connect-token.ts）を自分の AI に渡す。AI は HTTPS API
//   （/api/ai/v1/me/...）にヘッダ X-AI-Key で接続する。
// - キーの権限は「その出店者自身のレコードだけ」に限定する。キー
//   自体が所属（イベント・出店者）を保持し、API はキーから特定した
//   本人のレコードしか読み書きできない（他社のレコード・イベント
//   設定・消込には構造的に触れない）。
// - 主催者側のキーとは置き場所も形も分ける。E2 のチャット用 AI キー
//   （lib/chat-ai-key.ts、主催者発行・イベント単位・`ptc_` 形）とは
//   別コレクション（events/{eventId}/exhibitorAiKeys）・別接頭辞
//   （`pte_`）で、互いに通らない（チャットキーは /me 系を通らず、
//   自分専用キーはチャット AI API を通らない）。主催者の AI編集
//   キーは E5 で別途入る想定で、そちらとも分離する。
// - キーの保存は SHA-256 ハッシュのみ（平文は画面に出さず、
//   連携URLの暗号文の中だけに24時間入る）。
//   キーの形は `pte_<eventId>.<keyId>.<secret>`。eventId と keyId を
//   キーに含めることで、キー単体から所属を引ける（コレクション
//   グループ検索・追加インデックスは不要。E2 のチャットキーと同じ
//   作法）。secret は 24 バイトの乱数で、照合はタイミング安全に行う。
// - キー単位のレート制限つき（判定はチャットと同じ純粋関数を使う）。
// - AI が行った変更は exhibitorAiLogs に記録する（主催者が後から
//   確認できるようにするため。記録は lib/exhibitor-ai-log.ts）。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { prepareAiConnectToken } from './ai-connect-token';
import {
  evaluateChatPostQuota,
  readChatRateState,
} from './event-chat';

export const EXHIBITOR_AI_KEYS_COLLECTION = 'exhibitorAiKeys';
export const EXHIBITOR_AI_RATE_LIMITS_COLLECTION = 'exhibitorAiRateLimits';
/** 自分専用キー1本あたりの1分あたり上限（チャット用キーと同じ）。 */
export const EXHIBITOR_AI_RATE_LIMIT_PER_MINUTE = 60;
/** キーラベルの最大文字数。 */
export const MAX_EXHIBITOR_AI_KEY_LABEL_LENGTH = 40;

export interface ExhibitorAiKeySummary {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

export interface ResolvedExhibitorAiKey {
  eventId: string;
  exhibitorId: string;
  keyId: string;
  label: string;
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
    .collection(EXHIBITOR_AI_KEYS_COLLECTION);
}

/** キーラベルの保存時検証（純粋関数）。未指定は空文字。 */
export function normalizeExhibitorAiKeyLabel(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('キーの名前の形式が不正です');
  }
  const label = input.trim();
  if (label.length > MAX_EXHIBITOR_AI_KEY_LABEL_LENGTH) {
    throw new Error(
      `キーの名前は${MAX_EXHIBITOR_AI_KEY_LABEL_LENGTH}文字以内で入力してください`,
    );
  }
  return label;
}

/**
 * キー文字列 `pte_<eventId>.<keyId>.<secret>` を分解する（純粋関数）。
 * 形が合わなければ null。チャット用キー（`ptc_`）はここでは通らない。
 */
export function parseExhibitorAiKey(
  presented: unknown,
): { eventId: string; keyId: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const match =
    /^pte_([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(
      presented.trim(),
    );
  if (!match) return null;
  return { eventId: match[1], keyId: match[2], secret: match[3] };
}

/** ハッシュ同士のタイミング安全な比較（純粋関数）。 */
export function exhibitorAiSecretMatches(
  presentedSecret: string,
  storedHash: unknown,
): boolean {
  if (typeof storedHash !== 'string' || !storedHash) return false;
  const presentedHash = Buffer.from(hashSecret(presentedSecret), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (presentedHash.length !== expected.length) return false;
  return timingSafeEqual(presentedHash, expected);
}

/**
 * 自分専用キーを発行する。あわせて1回限り・24時間期限の連携用
 * トークン（lib/ai-connect-token.ts）を同一バッチで作る。画面へは
 * 連携URLと接続メッセージ（実キー入り）を発行直後だけ出す。
 * 平文キーはこの戻り値で1回だけ返り、発行APIもその1回だけ
 * ブラウザへ返す（保存はハッシュのみ）。
 */
export async function issueExhibitorAiKey(
  eventId: string,
  exhibitorId: string,
  label: string,
): Promise<{
  key: string;
  connectToken: string;
  connectTokenExpiresAt: string;
  summary: ExhibitorAiKeySummary;
}> {
  const ref = keysRef(eventId).doc();
  const secret = randomBytes(24).toString('base64url');
  const key = `pte_${eventId}.${ref.id}.${secret}`;
  const connect = prepareAiConnectToken({
    kind: 'exhibitor',
    eventId,
    keyId: ref.id,
    exhibitorId,
    key,
  });
  const batch = db.batch();
  batch.set(ref, {
    exhibitorId,
    hash: hashSecret(secret),
    label,
    createdAt: FieldValue.serverTimestamp(),
    lastUsedAt: null,
    revokedAt: null,
  });
  batch.set(connect.ref, connect.data);
  await batch.commit();
  const snap = await ref.get();
  return {
    key,
    connectToken: connect.token,
    connectTokenExpiresAt: connect.expiresAt,
    summary: {
      id: ref.id,
      label,
      createdAt: toIso(snap.data()?.createdAt),
      lastUsedAt: null,
      revokedAt: null,
      revoked: false,
    },
  };
}

function mapKeySummary(
  id: string,
  data: FirebaseFirestore.DocumentData,
): ExhibitorAiKeySummary {
  const revokedAt = toIso(data.revokedAt) || null;
  return {
    id,
    label: typeof data.label === 'string' ? data.label : '',
    createdAt: toIso(data.createdAt),
    lastUsedAt: toIso(data.lastUsedAt) || null,
    revokedAt,
    revoked: revokedAt !== null,
  };
}

/** 自分の発行済みキーのメタ情報一覧（平文・ハッシュは出さない、新しい順）。 */
export async function listExhibitorAiKeys(
  eventId: string,
  exhibitorId: string,
): Promise<ExhibitorAiKeySummary[]> {
  const snap = await keysRef(eventId)
    .where('exhibitorId', '==', exhibitorId)
    .get();
  return snap.docs
    .map((doc) => mapKeySummary(doc.id, doc.data()))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * 自分のキーを失効させる。他社のキー・存在しないキーは false
 * （キーに記録された exhibitorId が本人のものか必ず確認する）。
 */
export async function revokeExhibitorAiKey(
  eventId: string,
  exhibitorId: string,
  keyId: string,
): Promise<boolean> {
  const ref = keysRef(eventId).doc(keyId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  if (snap.data()?.exhibitorId !== exhibitorId) return false;
  if (snap.data()?.revokedAt) return true;
  await ref.update({ revokedAt: FieldValue.serverTimestamp() });
  return true;
}

/**
 * キー単体から所属（イベント・出店者）を特定する（/api/ai/v1/me 用）。
 * キーに含まれる eventId / keyId でドキュメントを引き、secret の
 * ハッシュをタイミング安全に比べる。失効済み・不一致は null。
 */
export async function findExhibitorAiKey(
  presented: string | null | undefined,
): Promise<ResolvedExhibitorAiKey | null> {
  const parsed = parseExhibitorAiKey(presented);
  if (!parsed) return null;
  const snap = await keysRef(parsed.eventId).doc(parsed.keyId).get();
  if (!snap.exists) return null;
  const data = snap.data() ?? {};
  if (data.revokedAt) return null;
  if (typeof data.exhibitorId !== 'string' || !data.exhibitorId) return null;
  if (!exhibitorAiSecretMatches(parsed.secret, data.hash)) return null;
  return {
    eventId: parsed.eventId,
    exhibitorId: data.exhibitorId,
    keyId: parsed.keyId,
    label: typeof data.label === 'string' ? data.label : '',
  };
}

/** キー単位のレート制限を消費する。通れば最終使用時刻も記録する。 */
export async function consumeExhibitorAiKeyQuota(
  eventId: string,
  keyId: string,
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const ref = db
    .collection('events')
    .doc(eventId)
    .collection(EXHIBITOR_AI_RATE_LIMITS_COLLECTION)
    .doc(keyId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const result = evaluateChatPostQuota(
      readChatRateState(snap.data()),
      Date.now(),
      EXHIBITOR_AI_RATE_LIMIT_PER_MINUTE,
    );
    if (!result.allowed) return result;
    tx.set(ref, {
      windowStartMs: result.next.windowStartMs,
      count: result.next.count,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(keysRef(eventId).doc(keyId), {
      lastUsedAt: FieldValue.serverTimestamp(),
    });
    return { allowed: true as const };
  });
}
