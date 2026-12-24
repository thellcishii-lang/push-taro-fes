// lib/event-ai-edit.ts
// 主催者の「AI編集キー」基盤（初詣ベース移植 E5）。
//
// 仕様（初詣の AI編集 v1 / 町おこし lib/event-ai-edit.ts と同じ設計を、
// EVENT の既存キー作法に適応したもの）:
// - 主催者は管理画面（AI連携）で「AI連携URL」を発行し、出てきた
//   連携URL（{origin}/ai-connect/{token}。キーとは別のトークン、
//   lib/ai-connect-token.ts）を自分の AI に渡すだけ。そのURL自体が
//   API ベースURLで、AI が開くと現在の状態・ガイドURL・キー入り
//   本文が返る（本文は最初に開いてから30分、ベースURL接続は
//   失効まで）
//   （app/ai-connect/[key]/route.ts）。AI は連携URLの続きにパスを
//   付けて（またはヘッダ X-AI-Key 形式で）接続し、
//   管理画面の代わりに運用（イベント設定・来場者画面設定・チャット
//   設定・プッシュ・チャンネル・タイムテーブル・出店者・クーポン・
//   問い合わせチャットの自動返信）を行う。
// - キーの形は `pta_<keyId>.<secret>`。E2 のチャット用キー
//   （`ptc_`、lib/chat-ai-key.ts）とも、E3 の出店者の自分専用キー
//   （`pte_`、lib/exhibitor-ai-key.ts）とも接頭辞・置き場所を分け、
//   互いに通らない（チャット用キーは AI編集 API を通らず、自分専用
//   キーも通らない。AI編集キーは /me 系を通らない）。チャットの
//   自動返信だけは、既存のチャット用キーと AI編集キーの両方を受け
//   付ける（lib/event-auth.ts の requireOrganizerAiKey）。
// - キーの保存は SHA-256 ハッシュのみ（平文は画面に出さず、
//   連携URLの暗号文の中だけに入る。失効後は連携URLを開いた時点で
//   暗号文も消え、接続は即座に止まる）。
//   API 照合は keyId でドキュメントを直接引く。連携URLはキーとは
//   別のトークン（lib/ai-connect-token.ts）で、キー単体を
//   URL に入れない。検索用ハッシュ（keyLookupHash = キー全体の
//   SHA-256）と findAiEditKey は旧・キー入り接続URL時代の互換として
//   残す（現行の連携URLでは使わない）。
// - キー単位のレート制限（1分60回・1日2,000回。初詣 v1 の提案値）。
//   カウンタは aiEditRateLimits に持つ。
// - AI が行った変更はすべて aiEditLogs に記録し、管理画面で見られる。
// - aiEditKeys / aiEditRateLimits / aiEditLogs はリセット・終了削除の
//   対象外（個人情報を含まない台帳。exhibitorAiKeys と同じ扱い）。
//
// データ配置: events/{eventId}/aiEditKeys/{keyId}
//             events/{eventId}/aiEditRateLimits/{keyId}
//             events/{eventId}/aiEditLogs/{logId}
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { prepareAiConnectToken } from './ai-connect-token';
import type { EventConfig } from './event';
import type { EventChatSettings } from './event-chat-settings';

export const AI_EDIT_KEYS_COLLECTION = 'aiEditKeys';
export const AI_EDIT_RATE_LIMITS_COLLECTION = 'aiEditRateLimits';
export const AI_EDIT_LOGS_COLLECTION = 'aiEditLogs';

/** レート制限（キー単位）。初詣 v1 の提案値と同じ。 */
export const AI_EDIT_RATE_LIMIT_PER_MINUTE = 60;
export const AI_EDIT_RATE_LIMIT_PER_DAY = 2000;

/** 編集履歴の表示上限（管理画面・新しい順）。 */
export const AI_EDIT_LOG_LIST_LIMIT = 50;

/** キーラベルの最大文字数（EVENT の既存キーと同じ）。 */
export const MAX_AI_EDIT_KEY_LABEL_LENGTH = 40;

export interface AiEditKeySummary {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revoked: boolean;
}

export interface AiEditLogEntry {
  id: string;
  keyId: string;
  keyLabel: string;
  action: string;
  target: string;
  summary: string;
  at: string | null;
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
    .collection(AI_EDIT_KEYS_COLLECTION);
}

function logsRef(eventId: string) {
  return db
    .collection('events')
    .doc(eventId)
    .collection(AI_EDIT_LOGS_COLLECTION);
}

// ─── 純粋関数: キー形式・ラベル・レート制限 ───

/** キーラベルの保存時検証（純粋関数）。未指定は空文字。 */
export function normalizeAiEditKeyLabel(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input !== 'string') {
    throw new Error('キーの名前の形式が不正です');
  }
  const label = input.trim();
  if (label.length > MAX_AI_EDIT_KEY_LABEL_LENGTH) {
    throw new Error(
      `キーの名前は${MAX_AI_EDIT_KEY_LABEL_LENGTH}文字以内で入力してください`,
    );
  }
  return label;
}

/**
 * キー文字列 `pta_<keyId>.<secret>` を分解する（純粋関数）。
 * 形が合わなければ null。チャット用キー（`ptc_`）と自分専用キー
 * （`pte_`）はここでは通らない（キー分離の要）。
 */
export function parseAiEditKey(
  presented: unknown,
): { keyId: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const match = /^pta_([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(
    presented.trim(),
  );
  if (!match) return null;
  return { keyId: match[1], secret: match[2] };
}

/** ハッシュ同士のタイミング安全な比較（純粋関数）。 */
export function aiEditSecretMatches(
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
 * キー単体から所属イベントを引くための検索用ハッシュ（互換用）
 * （純粋関数）。キー全体の SHA-256 で、findAiEditKey が
 * コレクショングループ検索（where keyLookupHash == …）に使う。
 * secret は24バイトの乱数なので SHA-256 からの逆算は現実的でなく、
 * 検索用に使える。本照合は従来どおり secret のハッシュ
 * （aiEditSecretMatches）が担い、これは候補を絞るための索引。
 */
export function aiEditKeyLookupHash(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/**
 * キーが期限切れか（純粋関数）。現行の発行では expiresAt を保存
 * しないため通常は false。将来 expiresAt（Timestamp / Date /
 * ISO文字列）を持つキーが入っても、期限切れを有効として扱わない
 * ための防御（町おこしと同じ形）。
 */
export function isAiEditKeyExpired(
  data: FirebaseFirestore.DocumentData | undefined,
  now: Date = new Date(),
): boolean {
  const raw = data?.expiresAt;
  if (!raw) return false;
  const date =
    typeof raw?.toDate === 'function'
      ? raw.toDate()
      : raw instanceof Date
        ? raw
        : typeof raw === 'string'
          ? new Date(raw)
          : null;
  if (!date || Number.isNaN(date.getTime())) return false;
  return date.getTime() <= now.getTime();
}

export interface AiEditQuotaState {
  /** 分ウィンドウのキー（epoch 分）。 */
  minuteKey: number;
  minuteCount: number;
  /** 日ウィンドウのキー（JST の 'YYYY-MM-DD'）。 */
  dayKey: string;
  dayCount: number;
}

/** JST の日付キー（'YYYY-MM-DD'）。UTC+9 にずらして ISO 文字列から取る。 */
export function aiEditJstDayKey(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

export function emptyAiEditQuotaState(now: Date): AiEditQuotaState {
  return {
    minuteKey: Math.floor(now.getTime() / 60000),
    minuteCount: 0,
    dayKey: aiEditJstDayKey(now),
    dayCount: 0,
  };
}

export type AiEditQuotaResult =
  | { allowed: true; state: AiEditQuotaState }
  | { allowed: false; state: AiEditQuotaState; retryAfterSeconds: number };

/**
 * レート制限の判定（純粋関数）。
 * ウィンドウが変わっていれば数え直し、範囲内なら 1 回分を消費した
 * 状態を返す。超えた場合は消費せず、再試行までの目安秒数を返す。
 */
export function evaluateAiEditQuota(
  state: AiEditQuotaState,
  now: Date,
): AiEditQuotaResult {
  const minuteKey = Math.floor(now.getTime() / 60000);
  const dayKey = aiEditJstDayKey(now);
  const current: AiEditQuotaState = {
    minuteKey,
    minuteCount: state.minuteKey === minuteKey ? state.minuteCount : 0,
    dayKey,
    dayCount: state.dayKey === dayKey ? state.dayCount : 0,
  };
  if (current.minuteCount >= AI_EDIT_RATE_LIMIT_PER_MINUTE) {
    const msIntoMinute = now.getTime() % 60000;
    return {
      allowed: false,
      state: current,
      retryAfterSeconds: Math.max(1, Math.ceil((60000 - msIntoMinute) / 1000)),
    };
  }
  if (current.dayCount >= AI_EDIT_RATE_LIMIT_PER_DAY) {
    return { allowed: false, state: current, retryAfterSeconds: 3600 };
  }
  return {
    allowed: true,
    state: {
      ...current,
      minuteCount: current.minuteCount + 1,
      dayCount: current.dayCount + 1,
    },
  };
}

/** Firestore に保存された値からレート制限の状態を読み解く（寛容）。 */
export function readAiEditQuotaState(
  data: FirebaseFirestore.DocumentData | undefined,
): AiEditQuotaState {
  return {
    minuteKey:
      typeof data?.quotaMinuteKey === 'number' ? data.quotaMinuteKey : 0,
    minuteCount:
      typeof data?.quotaMinuteCount === 'number' ? data.quotaMinuteCount : 0,
    dayKey: typeof data?.quotaDayKey === 'string' ? data.quotaDayKey : '',
    dayCount: typeof data?.quotaDayCount === 'number' ? data.quotaDayCount : 0,
  };
}

// ─── 純粋関数: 設定変更の要約 ───

/** AI 向け API で扱うイベント設定の項目（管理画面の編集項目と同じ範囲）。 */
export type AiEventSettings = Pick<
  EventConfig,
  | 'name'
  | 'startDate'
  | 'endDate'
  | 'resetMode'
  | 'resetTime'
  | 'defaultLocale'
  | 'admissionQrEnabled'
  | 'links'
  | 'backupRetentionDays'
  | 'status'
>;

/** イベント設定から AI 向けの項目だけを取り出す（純粋関数）。 */
export function pickAiEventSettings(event: EventConfig): AiEventSettings {
  return {
    name: event.name,
    startDate: event.startDate,
    endDate: event.endDate,
    resetMode: event.resetMode,
    resetTime: event.resetTime,
    defaultLocale: event.defaultLocale,
    admissionQrEnabled: event.admissionQrEnabled,
    links: event.links,
    backupRetentionDays: event.backupRetentionDays,
    status: event.status,
  };
}

const RESET_MODE_LABELS: Record<string, string> = {
  'full-daily': '毎日すべて消去',
  'keep-phones': '購読のみ毎日消去（端末情報は期間中保持）',
};

const STATUS_LABELS: Record<string, string> = {
  draft: '下書き',
  live: '開催中',
  ended: '終了',
};

/**
 * イベント設定の保存前後の差分を、日本語の短い要約行にする（純粋関数）。
 * AI が主催者へ報告するための文面と、編集履歴の要約に使う。
 */
export function summarizeEventSettingsDiff(
  before: AiEventSettings,
  after: AiEventSettings,
): string[] {
  const lines: string[] = [];
  if (before.name !== after.name) {
    lines.push(`イベント名を「${after.name}」に変更しました`);
  }
  if (before.startDate !== after.startDate || before.endDate !== after.endDate) {
    lines.push(`開催期間を ${after.startDate} 〜 ${after.endDate} に変更しました`);
  }
  if (before.status !== after.status) {
    lines.push(
      `イベントの状態を「${STATUS_LABELS[after.status] ?? after.status}」に変更しました`,
    );
  }
  if (before.resetMode !== after.resetMode) {
    lines.push(
      `日次リセット方式を「${RESET_MODE_LABELS[after.resetMode] ?? after.resetMode}」に変更しました`,
    );
  }
  if (before.resetTime !== after.resetTime) {
    lines.push(`リセット時刻を ${after.resetTime} に変更しました`);
  }
  if (before.defaultLocale !== after.defaultLocale) {
    lines.push(`デフォルト言語を ${after.defaultLocale} に変更しました`);
  }
  if (before.admissionQrEnabled !== after.admissionQrEnabled) {
    lines.push(
      after.admissionQrEnabled
        ? '入場用QRの取り込みを有効にしました'
        : '入場用QRの取り込みを無効にしました',
    );
  }
  if (JSON.stringify(before.links) !== JSON.stringify(after.links)) {
    lines.push(`主催者リンクを ${after.links.length} 件に変更しました`);
  }
  if (before.backupRetentionDays !== after.backupRetentionDays) {
    lines.push(
      `最終レポートのバックアップ保持日数を ${after.backupRetentionDays} 日に変更しました`,
    );
  }
  return lines;
}

const CHAT_BOOL_LABELS: Array<{
  key: keyof EventChatSettings;
  label: string;
}> = [
  { key: 'enabled', label: 'チャット全体' },
  { key: 'displayApp', label: '来場者画面へのチャットボタン表示' },
  { key: 'inquiryEnabled', label: '問い合わせチャット（来場者↔主催者）' },
  { key: 'openEnabled', label: 'イベント全体のオープンチャット' },
  { key: 'shopOpenEnabled', label: '出店者のオープンチャット' },
  { key: 'organizerShopEnabled', label: '出店者↔主催者チャット' },
  { key: 'aiAutoReply', label: 'AI自動返信' },
];

const SHOP_MODE_LABELS: Record<string, string> = {
  off: 'オフ',
  free: '無料',
  paid: '有料',
};

/**
 * チャット設定の保存前後の差分を、日本語の短い要約行にする（純粋関数）。
 */
export function summarizeChatSettingsDiff(
  before: EventChatSettings,
  after: EventChatSettings,
): string[] {
  const lines: string[] = [];
  for (const { key, label } of CHAT_BOOL_LABELS) {
    if (before[key] !== after[key]) {
      lines.push(`${label}を${after[key] ? 'オン' : 'オフ'}にしました`);
    }
  }
  if (before.shopMode !== after.shopMode) {
    lines.push(
      `出店者チャット（来場者↔出店者）を「${SHOP_MODE_LABELS[after.shopMode] ?? after.shopMode}」にしました`,
    );
  }
  if (before.shopChatPrice !== after.shopChatPrice) {
    lines.push(
      after.shopChatPrice === null
        ? '有料チャットの金額を未設定に戻しました'
        : `有料チャットの金額を ${after.shopChatPrice} 円に変更しました`,
    );
  }
  if (before.organizerComment !== after.organizerComment) {
    lines.push(
      after.organizerComment
        ? `主催者のひとことを「${after.organizerComment}」に変更しました`
        : '主催者のひとことを空に戻しました',
    );
  }
  if (before.organizerIconUrl !== after.organizerIconUrl) {
    lines.push(
      after.organizerIconUrl
        ? '主催者のチャットアイコンを変更しました'
        : '主催者のチャットアイコンを外しました',
    );
  }
  return lines;
}

// ─── Firestore 読み書き ───

/**
 * AI編集キーを発行する。あわせて連携用
 * トークン（lib/ai-connect-token.ts）を同一バッチで作り、画面へは
 * その連携URLだけを出す。平文キーはこの戻り値で1回だけ返るが、
 * 発行APIはブラウザへ返さない（連携URLの中に暗号化して入る）。
 */
export async function issueAiEditKey(
  eventId: string,
  label: string,
): Promise<{
  key: string;
  connectToken: string;
  connectTokenExpiresAt: string;
  summary: AiEditKeySummary;
}> {
  const ref = keysRef(eventId).doc();
  const secret = randomBytes(24).toString('base64url');
  const key = `pta_${ref.id}.${secret}`;
  const connect = prepareAiConnectToken({
    kind: 'organizer',
    eventId,
    keyId: ref.id,
    key,
  });
  const batch = db.batch();
  batch.set(ref, {
    label,
    hash: hashSecret(secret),
    // キー単体から所属イベントを引くための検索用ハッシュ。
    keyLookupHash: aiEditKeyLookupHash(key),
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

function mapAiEditKeySummary(
  id: string,
  data: FirebaseFirestore.DocumentData,
): AiEditKeySummary {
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

/** 発行済みキーのメタ情報一覧（平文・ハッシュは出さない、新しい順）。 */
export async function listAiEditKeys(
  eventId: string,
): Promise<AiEditKeySummary[]> {
  const snap = await keysRef(eventId).get();
  return snap.docs
    .map((doc) => mapAiEditKeySummary(doc.id, doc.data()))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** キーを失効させる。対象が無ければ false。 */
export async function revokeAiEditKey(
  eventId: string,
  keyId: string,
): Promise<boolean> {
  const ref = keysRef(eventId).doc(keyId);
  const snap = await ref.get();
  if (!snap.exists) return false;
  if (snap.data()?.revokedAt) return true;
  await ref.update({ revokedAt: FieldValue.serverTimestamp() });
  return true;
}

export type VerifyAiEditKeyResult =
  | { ok: true; keyId: string; label: string }
  | { ok: false; reason: 'missing' | 'invalid' | 'revoked' };

/** 提示された鍵をイベントの AI編集キーと照合する。 */
export async function verifyAiEditKey(
  eventId: string,
  presented: string | null | undefined,
): Promise<VerifyAiEditKeyResult> {
  const parsed = parseAiEditKey(presented);
  if (!parsed) {
    return { ok: false, reason: presented ? 'invalid' : 'missing' };
  }
  const snap = await keysRef(eventId).doc(parsed.keyId).get();
  if (!snap.exists) return { ok: false, reason: 'invalid' };
  const data = snap.data() ?? {};
  if (data.revokedAt) return { ok: false, reason: 'revoked' };
  if (!aiEditSecretMatches(parsed.secret, data.hash)) {
    return { ok: false, reason: 'invalid' };
  }
  return {
    ok: true,
    keyId: parsed.keyId,
    label: typeof data.label === 'string' ? data.label : '',
  };
}

export interface ResolvedAiEditKey {
  eventId: string;
  keyId: string;
  label: string;
}

/**
 * キー単体から所属イベントを特定する（旧・キー入り接続URL時代の
 * 互換用。現行の連携URLは lib/ai-connect-token.ts のトークンで、
 * ここは使わない）。
 * 検索用ハッシュ（keyLookupHash）でコレクショングループ検索して
 * 候補を絞り、本照合は従来どおり secret のハッシュで行う。
 * 失効済み・期限切れは候補から外す。
 * レート制限は消費せず、最終利用時刻も更新しない。
 */
export async function findAiEditKey(
  presented: string | null | undefined,
): Promise<ResolvedAiEditKey | null> {
  const key = typeof presented === 'string' ? presented.trim() : '';
  const parsed = parseAiEditKey(key);
  if (!parsed) return null;
  const snap = await db
    .collectionGroup(AI_EDIT_KEYS_COLLECTION)
    .where('keyLookupHash', '==', aiEditKeyLookupHash(key))
    .get();
  for (const doc of snap.docs) {
    if (doc.id !== parsed.keyId) continue;
    const data = doc.data() ?? {};
    if (data.revokedAt || isAiEditKeyExpired(data)) continue;
    if (!aiEditSecretMatches(parsed.secret, data.hash)) continue;
    const eventRef = doc.ref.parent.parent;
    if (!eventRef) continue;
    return {
      eventId: eventRef.id,
      keyId: doc.id,
      label: typeof data.label === 'string' ? data.label : '',
    };
  }
  return null;
}

/**
 * キー単位のレート制限を消費する。通れば最終使用時刻も記録する。
 * カウンタは aiEditRateLimits に持ち、トランザクションで判定と
 * 加算を同時に行う。制限を超えた場合は消費しない。
 */
export async function consumeAiEditQuota(
  eventId: string,
  keyId: string,
  now: Date = new Date(),
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const ref = db
    .collection('events')
    .doc(eventId)
    .collection(AI_EDIT_RATE_LIMITS_COLLECTION)
    .doc(keyId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const result = evaluateAiEditQuota(readAiEditQuotaState(snap.data()), now);
    if (!result.allowed) {
      return { allowed: false as const, retryAfterSeconds: result.retryAfterSeconds };
    }
    tx.set(ref, {
      quotaMinuteKey: result.state.minuteKey,
      quotaMinuteCount: result.state.minuteCount,
      quotaDayKey: result.state.dayKey,
      quotaDayCount: result.state.dayCount,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(keysRef(eventId).doc(keyId), {
      lastUsedAt: FieldValue.serverTimestamp(),
    });
    return { allowed: true as const };
  });
}

// ─── 編集履歴 ───

/** AI が行った変更を履歴に1件記録する。 */
export async function recordAiEditLog(
  eventId: string,
  entry: {
    keyId: string;
    keyLabel: string;
    action: string;
    target: string;
    summary: string;
  },
): Promise<void> {
  await logsRef(eventId).doc().set({
    keyId: entry.keyId,
    keyLabel: entry.keyLabel,
    action: entry.action,
    target: entry.target,
    summary: entry.summary,
    at: FieldValue.serverTimestamp(),
  });
}

function mapAiEditLog(
  id: string,
  data: FirebaseFirestore.DocumentData,
): AiEditLogEntry {
  return {
    id,
    keyId: typeof data.keyId === 'string' ? data.keyId : '',
    keyLabel: typeof data.keyLabel === 'string' ? data.keyLabel : '',
    action: typeof data.action === 'string' ? data.action : '',
    target: typeof data.target === 'string' ? data.target : '',
    summary: typeof data.summary === 'string' ? data.summary : '',
    at: toIso(data.at) || null,
  };
}

/** 編集履歴（新しい順）。管理画面の表示用。 */
export async function listAiEditLogs(
  eventId: string,
  limit: number = AI_EDIT_LOG_LIST_LIMIT,
): Promise<AiEditLogEntry[]> {
  const snap = await logsRef(eventId).get();
  return snap.docs
    .map((doc) => mapAiEditLog(doc.id, doc.data()))
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, limit);
}
