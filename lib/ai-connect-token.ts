// lib/ai-connect-token.ts
// AI連携URL（/ai-connect/{token}）の1回限りトークン（2026-12-24
// 石井さん決定）。キー発行時に、キーそのものとは別の連携用トークンを
// 1つ出し、画面にはそのURLだけを表示する。
//
// 仕様:
// - 連携用URLは1度だけ開ける。最初に成功した取得で消費され
//   （consumedAt を記録）、以後は理由を区別しない 404 になる。
// - 発行から24時間で期限切れ（expiresAt）。期限切れも同じ 404。
// - トークンはキーに紐付く。キーが失効していれば開けない。
// - 保存はトークン secret の SHA-256 ハッシュのみ。AI へ渡すキー
//   平文は、トークン secret から導いた鍵で AES-256-GCM 暗号化して
//   保存する（DB だけ漏れても、URL を知らなければキーは復元
//   できない）。消費・期限切れ・失効の確認時には暗号文を消す。
// - 消費は Firestore トランザクションで原子的に行う（同時取得でも
//   成功するのは1つだけ）。
//
// トークンの形: ptl_<a|e>.<eventId>.<keyId>.<tokenId>.<secret>
//   a = 主催者キー（aiEditKeys）、e = 出店者キー（exhibitorAiKeys）。
//   eventId / keyId / tokenId を含めることで、コレクショングループ
//   検索や追加インデックスなしにドキュメントを直接引ける
//   （出店者キー pte_ と同じ作法）。
//
// データ配置: events/{eventId}/aiConnectTokens/{tokenId}
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';

export const AI_CONNECT_TOKENS_COLLECTION = 'aiConnectTokens';

/** 連携用URLの有効期間（発行から24時間）。 */
export const AI_CONNECT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export type AiConnectTokenKind = 'organizer' | 'exhibitor';

const KIND_CODE: Record<AiConnectTokenKind, string> = {
  organizer: 'a',
  exhibitor: 'e',
};

/** 紐付くキーのコレクション（lib/event-ai-edit.ts / lib/exhibitor-ai-key.ts と同じ名前）。 */
const KEY_COLLECTION: Record<AiConnectTokenKind, string> = {
  organizer: 'aiEditKeys',
  exhibitor: 'exhibitorAiKeys',
};

export interface ParsedAiConnectToken {
  kind: AiConnectTokenKind;
  eventId: string;
  keyId: string;
  tokenId: string;
  secret: string;
}

export interface ConsumedAiConnectToken {
  kind: AiConnectTokenKind;
  eventId: string;
  keyId: string;
  exhibitorId: string | null;
  /** AI へ渡すキー平文（この1回の取得でのみ復元される）。 */
  key: string;
}

interface EncryptedKey {
  iv: string;
  tag: string;
  data: string;
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

function tokensRef(eventId: string) {
  return db
    .collection('events')
    .doc(eventId)
    .collection(AI_CONNECT_TOKENS_COLLECTION);
}

function toMillis(value: unknown): number | null {
  if (!value) return null;
  if (typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().getTime();
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === 'number') return value;
  return null;
}

// ─── 純粋関数: トークン形式・暗号化 ───

/** トークン文字列を分解する（純粋関数）。形が合わなければ null。 */
export function parseAiConnectToken(
  presented: unknown,
): ParsedAiConnectToken | null {
  if (typeof presented !== 'string') return null;
  const match =
    /^ptl_([ae])\.([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{32,128})$/.exec(
      presented.trim(),
    );
  if (!match) return null;
  return {
    kind: match[1] === 'a' ? 'organizer' : 'exhibitor',
    eventId: match[2],
    keyId: match[3],
    tokenId: match[4],
    secret: match[5],
  };
}

/** ハッシュ同士のタイミング安全な比較（純粋関数）。 */
export function aiConnectTokenSecretMatches(
  presentedSecret: string,
  storedHash: unknown,
): boolean {
  if (typeof storedHash !== 'string' || !storedHash) return false;
  const presentedHash = Buffer.from(hashSecret(presentedSecret), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (presentedHash.length !== expected.length) return false;
  return timingSafeEqual(presentedHash, expected);
}

function encryptionKey(secret: string): Buffer {
  return createHash('sha256')
    .update(`ai-connect-token:v1:${secret}`, 'utf8')
    .digest();
}

function aadOf(parsed: Omit<ParsedAiConnectToken, 'secret'>): Buffer {
  return Buffer.from(
    `${parsed.kind}:${parsed.eventId}:${parsed.keyId}:${parsed.tokenId}`,
    'utf8',
  );
}

/**
 * キー平文をトークン secret 由来の鍵で暗号化する（純粋関数）。
 * URL（secret）を知らない限り復元できない形で保存するためのもの。
 */
export function encryptAiConnectKey(input: {
  parsed: Omit<ParsedAiConnectToken, 'secret'>;
  secret: string;
  key: string;
}): EncryptedKey {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(input.secret), iv);
  cipher.setAAD(aadOf(input.parsed));
  const data = Buffer.concat([
    cipher.update(input.key, 'utf8'),
    cipher.final(),
  ]);
  return {
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: data.toString('base64url'),
  };
}

/** 暗号化されたキー平文を復元する（純粋関数）。壊れていれば null。 */
export function decryptAiConnectKey(input: {
  parsed: Omit<ParsedAiConnectToken, 'secret'>;
  secret: string;
  encrypted: unknown;
}): string | null {
  const enc = input.encrypted as Partial<EncryptedKey> | null;
  if (
    !enc ||
    typeof enc.iv !== 'string' ||
    typeof enc.tag !== 'string' ||
    typeof enc.data !== 'string'
  ) {
    return null;
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(input.secret),
      Buffer.from(enc.iv, 'base64url'),
    );
    decipher.setAAD(aadOf(input.parsed));
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(enc.data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

// ─── 発行 ───

export interface PreparedAiConnectToken {
  ref: FirebaseFirestore.DocumentReference;
  data: Record<string, unknown>;
  token: string;
  expiresAt: string;
}

/**
 * 1回限りトークンのドキュメントを用意する（書き込みは呼び出し側）。
 * キー発行と同一バッチで書けるよう、ref と data を返す。
 */
export function prepareAiConnectToken(input: {
  kind: AiConnectTokenKind;
  eventId: string;
  keyId: string;
  exhibitorId?: string | null;
  key: string;
  now?: Date;
}): PreparedAiConnectToken {
  const now = input.now ?? new Date();
  const ref = tokensRef(input.eventId).doc();
  const secret = randomBytes(32).toString('base64url');
  const parsed = {
    kind: input.kind,
    eventId: input.eventId,
    keyId: input.keyId,
    tokenId: ref.id,
  };
  const expiresAt = new Date(now.getTime() + AI_CONNECT_TOKEN_TTL_MS);
  return {
    ref,
    token: `ptl_${KIND_CODE[input.kind]}.${input.eventId}.${input.keyId}.${ref.id}.${secret}`,
    expiresAt: expiresAt.toISOString(),
    data: {
      kind: input.kind,
      keyId: input.keyId,
      exhibitorId: input.exhibitorId ?? null,
      hash: hashSecret(secret),
      encryptedKey: encryptAiConnectKey({ parsed, secret, key: input.key }),
      createdAt: FieldValue.serverTimestamp(),
      expiresAt,
      consumedAt: null,
    },
  };
}

// ─── 消費（1回だけ開ける） ───

/**
 * トークンを消費してキー平文を1回だけ返す。
 * 無効・消費済み・期限切れ・キー失効はすべて null（呼び出し側は
 * 理由を区別しない 404 にする）。判定と consumedAt の記録は同一
 * トランザクションで行うため、同時取得でも成功は1つだけ。
 */
export async function consumeAiConnectToken(
  presented: string | null | undefined,
  now: Date = new Date(),
): Promise<ConsumedAiConnectToken | null> {
  const parsed = parseAiConnectToken(presented);
  if (!parsed) return null;
  const tokenRef = tokensRef(parsed.eventId).doc(parsed.tokenId);
  const keyRef = db
    .collection('events')
    .doc(parsed.eventId)
    .collection(KEY_COLLECTION[parsed.kind])
    .doc(parsed.keyId);

  return db.runTransaction(async (tx) => {
    const tokenSnap = await tx.get(tokenRef);
    const keySnap = await tx.get(keyRef);
    if (!tokenSnap.exists) return null;
    const data = tokenSnap.data() ?? {};
    // 形・紐付け・secret が合わないものは何も変えずに倒す
    // （tokenId だけ知っている第三者に暗号文を消させない）。
    if (
      data.kind !== parsed.kind ||
      data.keyId !== parsed.keyId ||
      !aiConnectTokenSecretMatches(parsed.secret, data.hash)
    ) {
      return null;
    }
    const purge = () => {
      if (data.encryptedKey) tx.update(tokenRef, { encryptedKey: null });
    };
    if (data.consumedAt) {
      purge();
      return null;
    }
    const expiresAtMs = toMillis(data.expiresAt);
    if (expiresAtMs === null || expiresAtMs <= now.getTime()) {
      purge();
      return null;
    }
    const keyData = keySnap.exists ? (keySnap.data() ?? {}) : null;
    if (!keyData || keyData.revokedAt) {
      purge();
      return null;
    }
    if (
      parsed.kind === 'exhibitor' &&
      (typeof data.exhibitorId !== 'string' ||
        !data.exhibitorId ||
        keyData.exhibitorId !== data.exhibitorId)
    ) {
      purge();
      return null;
    }
    const key = decryptAiConnectKey({
      parsed,
      secret: parsed.secret,
      encrypted: data.encryptedKey,
    });
    if (!key) {
      purge();
      return null;
    }
    tx.update(tokenRef, {
      consumedAt: now,
      encryptedKey: null,
    });
    return {
      kind: parsed.kind,
      eventId: parsed.eventId,
      keyId: parsed.keyId,
      exhibitorId:
        typeof data.exhibitorId === 'string' ? data.exhibitorId : null,
      key,
    };
  });
}
