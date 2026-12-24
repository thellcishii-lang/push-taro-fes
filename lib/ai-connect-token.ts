// lib/ai-connect-token.ts
// AI連携URL（/ai-connect/{token}）のトークン基盤（DX-taro と同じ入口。
// 2026-12-24 町おこし #100〜#102 で Dola 接続確認済みの形を移植）。
//
// 仕様:
// - 連携URL自体が API ベースURL。続きにパス（/setup-status 等）を
//   付けて叩く形で、認証ヘッダーは不要（URL自体が鍵。サーバー側で
//   キーを復号して内部APIへ中継する。中継は
//   app/ai-connect/[key]/[...path]/route.ts）。
// - ページ本文は最初に開いてから30分以内なら何度でも開ける。30分を
//   過ぎると本文（キー入り）は表示されなくなるが、ベースURLでの
//   接続はキーが失効するまで使える。発行から24時間以内に一度も
//   開かれなければ期限切れ（理由を区別しない同じ404）。
// - URLに入るのは生キーではなく、キーとは別のトークン。トークンは
//   ドットの無い base64url 1文字列（種別・イベントID・キーID・
//   トークンID・秘密を包む）で、リンク解析で切れない形。旧形式
//   （ドット区切り ptl_...）も読み取りだけ受け付ける。
// - 保存はトークン secret の SHA-256 ハッシュのみ。AI へ渡すキー
//   平文は、トークン secret から導いた鍵で AES-256-GCM 暗号化して
//   保存する（DB だけ漏れても、URL を知らなければキーは復元
//   できない）。未開封のまま期限切れ・キー失効の確認時には
//   暗号文を消す。開いた後もベースURL中継で要るため暗号文は残す。
// - 最初に開いた時刻（openedAt）はトランザクションで1回だけ記録
//   する（30分の本文表示猶予の起点）。HEAD・プリフェッチでは
//   ここまで来ない（ルート側で弾く）ため記録されない。
//
// データ配置: events/{eventId}/aiConnectTokens/{tokenId}
// （トークンにイベントID・キーID・トークンIDを含むため、追加
// インデックスなしにドキュメントを直接引ける）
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

/** 連携URLを最初に開くまでの有効期間（発行から24時間）。 */
export const AI_CONNECT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** ページ本文を表示する猶予（最初に開いてから30分）。 */
export const AI_CONNECT_PAGE_WINDOW_MS = 30 * 60 * 1000;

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

export interface OpenedAiConnectToken {
  kind: AiConnectTokenKind;
  eventId: string;
  keyId: string;
  exhibitorId: string | null;
  /** 復号したキー平文（本文表示猶予内と内部中継でのみ使う）。 */
  key: string;
  /** 最初に開いた時刻（30分の本文表示猶予の起点）。 */
  openedAt: Date;
  /** ページ本文（キー入り）を表示してよい期間内か。 */
  bodyVisible: boolean;
}

/** 旧名の互換エイリアス。 */
export type ConsumedAiConnectToken = OpenedAiConnectToken;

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
  const token = presented.trim();
  if (!token || token.length > 600 || /\s/.test(token)) return null;
  // 新形式: ドットの無い base64url 1文字列（JSON 配列を包む）。
  if (!token.includes('.')) {
    if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!Array.isArray(decoded) || decoded.length !== 5) return null;
    const [kindPart, eventId, keyId, tokenId, sec] = decoded as unknown[];
    if (kindPart !== 'a' && kindPart !== 'e') return null;
    if (
      typeof eventId !== 'string' ||
      typeof keyId !== 'string' ||
      typeof tokenId !== 'string' ||
      typeof sec !== 'string'
    ) {
      return null;
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(eventId)) return null;
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(keyId)) return null;
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(tokenId)) return null;
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(sec)) return null;
    // 正規形だけ受ける（同じ内容の別表記を弾く）。
    const canonical = Buffer.from(
      JSON.stringify([kindPart, eventId, keyId, tokenId, sec]),
      'utf8',
    ).toString('base64url');
    if (canonical !== token) return null;
    return {
      kind: kindPart === 'a' ? 'organizer' : 'exhibitor',
      eventId,
      keyId,
      tokenId,
      secret: sec,
    };
  }
  // 旧形式（ドット区切り）: 発行済みURLの読み取り互換だけ残す。
  const match =
    /^ptl_([ae])\.([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{32,128})$/.exec(
      token,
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
 * 連携トークンのドキュメントを用意する（書き込みは呼び出し側）。
 * キー発行と同一バッチで書けるよう、ref と data を返す。
 * トークンはドットの無い1文字列（リンク解析で切れない形）。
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
    token: Buffer.from(
      JSON.stringify([
        KIND_CODE[input.kind],
        input.eventId,
        input.keyId,
        ref.id,
        secret,
      ]),
      'utf8',
    ).toString('base64url'),
    expiresAt: expiresAt.toISOString(),
    data: {
      kind: input.kind,
      keyId: input.keyId,
      exhibitorId: input.exhibitorId ?? null,
      hash: hashSecret(secret),
      encryptedKey: encryptAiConnectKey({ parsed, secret, key: input.key }),
      createdAt: FieldValue.serverTimestamp(),
      expiresAt,
      openedAt: null,
      /** 旧仕様（1回限り）の残置項目。新規発行では常に null。 */
      consumedAt: null,
    },
  };
}

// ─── 開く（ページ表示・API中継の共通入口） ───

/**
 * 連携URLのトークンを開く。最初に開いた時刻はトランザクションで
 * 1回だけ記録し、本文表示猶予（最初に開いてから30分）の判定に
 * 使う。猶予を過ぎてもベースURLでの接続はキーが失効するまで
 * 使えるため、暗号文は消さない。
 * 無効・未開封のまま24時間経過・キー失効はすべて null（呼び出し
 * 側は理由を区別しない 404 にする）。
 */
export async function openAiConnectToken(
  presented: string | null | undefined,
  now: Date = new Date(),
): Promise<OpenedAiConnectToken | null> {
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
    // 旧仕様の consumedAt は「開いた時刻」として扱う（暗号文が
    // 残っていれば猶予判定に使い、消えていれば復号で倒れる）。
    const openedAtMs = toMillis(data.openedAt) ?? toMillis(data.consumedAt);
    if (openedAtMs === null) {
      const expiresAtMs = toMillis(data.expiresAt);
      if (expiresAtMs === null || expiresAtMs <= now.getTime()) {
        purge();
        return null;
      }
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
    const openedAt = openedAtMs === null ? now : new Date(openedAtMs);
    if (openedAtMs === null) {
      tx.update(tokenRef, { openedAt: now });
    }
    return {
      kind: parsed.kind,
      eventId: parsed.eventId,
      keyId: parsed.keyId,
      exhibitorId:
        typeof data.exhibitorId === 'string' ? data.exhibitorId : null,
      key,
      openedAt,
      bodyVisible:
        now.getTime() - openedAt.getTime() < AI_CONNECT_PAGE_WINDOW_MS,
    };
  });
}

/** 旧名の互換エイリアス（消費はしない）。 */
export const consumeAiConnectToken = openAiConnectToken;
