// lib/event-auth.ts
// EVENT の API 用認証ヘルパー。
// 既存の店舗向け API（coupon-history 等）と同じ方式:
// Authorization: Bearer <Firebase IDトークン> を検証して uid を返す。
import { authAdmin } from './firebase-admin';
import {
  consumeExhibitorAiKeyQuota,
  findExhibitorAiKey,
} from './exhibitor-ai-key';
import {
  consumeAiEditQuota,
  parseAiEditKey,
  verifyAiEditKey,
} from './event-ai-edit';
import { requireAiChatKey } from './chat-ai-key';
import { exhibitorSessionUid } from './exhibitor-access';

export async function getUidFromRequest(
  request: Request,
): Promise<string | null> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  try {
    const decoded = await authAdmin.verifyIdToken(authHeader.slice(7));
    return decoded.uid;
  } catch {
    return null;
  }
}

/** 出店者セッション（カスタムトークン）のクレームから復元した所属。 */
export interface ExhibitorSession {
  eventId: string;
  exhibitorId: string;
}

export interface RequestAuth {
  uid: string;
  /** 出店者セッションなら所属イベントと出店者 ID。通常ログインは null。 */
  exhibitor: ExhibitorSession | null;
}

/**
 * ID トークンを検証し、uid と出店者セッション情報を返す。
 * 出店者セッションは、ログイン API が発行したカスタムトークン由来のものだけを
 * 認める：role クレームが 'exhibitor' で、eventId / exhibitorId クレームと
 * 合成 uid が一致する場合に限る（自称クレームだけでは通さない）。
 */
export async function getRequestAuth(
  request: Request,
): Promise<RequestAuth | null> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  try {
    const decoded = await authAdmin.verifyIdToken(authHeader.slice(7));
    const claims = decoded as unknown as Record<string, unknown>;
    let exhibitor: ExhibitorSession | null = null;
    const claimEventId = claims.eventId;
    const claimExhibitorId = claims.exhibitorId;
    if (
      claims.role === 'exhibitor' &&
      typeof claimEventId === 'string' &&
      typeof claimExhibitorId === 'string' &&
      decoded.uid === exhibitorSessionUid(claimEventId, claimExhibitorId)
    ) {
      exhibitor = { eventId: claimEventId, exhibitorId: claimExhibitorId };
    }
    return { uid: decoded.uid, exhibitor };
  } catch {
    return null;
  }
}

import { NextResponse } from 'next/server';
import { EventConfig } from './event';
import { getEvent } from './event-store';
import { getExhibitor, type EventExhibitor } from './event-coupon';
import { findOrganizerByOwnerUid, shouldBlockForPasswordChange } from './organizers';

/**
 * 初回パスワード変更ゲート。
 * 契約者レコードがあり mustChangePassword が立っている間は、
 * 変更系 API を 403 で止める。契約者レコードが無いユーザー
 * （運営アカウント、手動作成のアカウント）は対象外。
 * ブロックすべき場合は NextResponse を、そうでなければ null を返す。
 */
export async function passwordChangeBlock(
  uid: string,
): Promise<NextResponse | null> {
  const organizer = await findOrganizerByOwnerUid(uid);
  if (!shouldBlockForPasswordChange(organizer)) return null;
  return NextResponse.json(
    { error: 'パスワード変更が必要です' },
    { status: 403 },
  );
}

/**
 * 主催者本人のイベントだけを対象にする API 用ガード。
 * 認証なし=401、イベントなし=404、他人のイベント=403 を返す。
 * 本人確認のあと、初回パスワード変更が未完了なら 403 で止める。
 */
export async function requireEventOwner(
  request: Request,
  eventId: string,
): Promise<
  | { uid: string; event: EventConfig }
  | { error: NextResponse }
> {
  const uid = await getUidFromRequest(request);
  if (!uid) {
    return { error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }) };
  }
  const event = await getEvent(eventId);
  if (!event) {
    return { error: NextResponse.json({ error: 'イベントが見つかりません' }, { status: 404 }) };
  }
  if (event.ownerUid !== uid) {
    return { error: NextResponse.json({ error: '権限がありません' }, { status: 403 }) };
  }
  const block = await passwordChangeBlock(uid);
  if (block) return { error: block };
  return { uid, event };
}

export async function requireExhibitorAiKey(
  request: Request,
): Promise<
  | {
      keyId: string;
      keyLabel: string;
      eventId: string;
      event: EventConfig;
      exhibitor: EventExhibitor;
    }
  | { error: NextResponse }
> {
  const resolved = await findExhibitorAiKey(request.headers.get('X-AI-Key'));
  if (!resolved) {
    return {
      error: NextResponse.json(
        {
          error:
            'キーが正しくありません。キーが失効している可能性があるため、出店者画面（消込画面）のAI連携でキーの状態を確認してください。',
        },
        { status: 401 },
      ),
    };
  }
  const event = await getEvent(resolved.eventId);
  const exhibitor = event
    ? await getExhibitor(resolved.eventId, resolved.exhibitorId)
    : null;
  if (!event || !exhibitor) {
    return {
      error: NextResponse.json(
        {
          error:
            'このキーの出店者が見つかりません。出店者画面（消込画面）のAI連携でキーを発行し直してください。',
        },
        { status: 401 },
      ),
    };
  }
  const quota = await consumeExhibitorAiKeyQuota(
    resolved.eventId,
    resolved.keyId,
  );
  if (!quota.allowed) {
    return {
      error: NextResponse.json(
        {
          error: `利用回数の上限に達しました。${quota.retryAfterSeconds}秒ほど待ってから再試行してください。`,
          retryAfterSeconds: quota.retryAfterSeconds,
        },
        { status: 429 },
      ),
    };
  }
  return {
    keyId: resolved.keyId,
    keyLabel: resolved.label,
    eventId: resolved.eventId,
    event,
    exhibitor,
  };
}

export async function requireEventExhibitor(
  request: Request,
  eventId: string,
): Promise<
  | { exhibitor: EventExhibitor; event: EventConfig }
  | { error: NextResponse }
> {
  const auth = await getRequestAuth(request);
  if (!auth) {
    return {
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    };
  }
  const event = await getEvent(eventId);
  if (!event) {
    return {
      error: NextResponse.json(
        { error: 'イベントが見つかりません' },
        { status: 404 },
      ),
    };
  }
  if (auth.exhibitor && auth.exhibitor.eventId === eventId) {
    const exhibitor = await getExhibitor(eventId, auth.exhibitor.exhibitorId);
    if (exhibitor) return { exhibitor, event };
  }
  if (event.ownerUid === auth.uid) {
    return {
      error: NextResponse.json(
        { error: 'この操作は出店者だけが行えます' },
        { status: 403 },
      ),
    };
  }
  return {
    error: NextResponse.json(
      { error: 'このイベントの出店者として登録されていません' },
      { status: 403 },
    ),
  };
}

/**
 * AI編集キー版のガード（/api/ai/v1/events/[eventId]/... の主催者向け
 * API 用。初詣ベース移植 E5）。ヘッダ X-AI-Key を AI編集キーの台帳
 * （lib/event-ai-edit.ts）と照合する。
 * - イベントなし=404、キーなし・不一致・失効済み=401
 * - 主催者の初回パスワード変更が未完了なら 403（管理画面と同じゲート）
 * - キー単位のレート制限を超えたら 429
 * チャット用キー（ptc_）と自分専用キー（pte_）は形の時点で通らない。
 * エラーメッセージは、AI が読み直して主催者に伝えられるよう文章で
 * 返す（初詣の AI編集キーガードと同じ作法）。
 */
export async function requireAiEditKey(
  request: Request,
  eventId: string,
): Promise<
  | { keyId: string; keyLabel: string; event: EventConfig }
  | { error: NextResponse }
> {
  const event = await getEvent(eventId);
  if (!event) {
    return {
      error: NextResponse.json(
        { error: 'イベントが見つかりません。イベントIDを確認してください。' },
        { status: 404 },
      ),
    };
  }
  const verified = await verifyAiEditKey(
    eventId,
    request.headers.get('X-AI-Key'),
  );
  if (!verified.ok) {
    return {
      error: NextResponse.json(
        {
          error:
            'AI編集キーが正しくありません。キーが失効している可能性があるため、主催者に管理画面（設定のAI設定）でキーの状態を確認してもらってください。',
        },
        { status: 401 },
      ),
    };
  }
  const block = await passwordChangeBlock(event.ownerUid);
  if (block) return { error: block };
  const quota = await consumeAiEditQuota(eventId, verified.keyId);
  if (!quota.allowed) {
    return {
      error: NextResponse.json(
        {
          error: `利用回数の上限に達しました。${quota.retryAfterSeconds}秒ほど待ってから再試行してください。`,
          retryAfterSeconds: quota.retryAfterSeconds,
        },
        { status: 429 },
      ),
    };
  }
  return { keyId: verified.keyId, keyLabel: verified.label, event };
}

/**
 * チャット自動返信 API 用のガード。E2 のチャット用キー（ptc_）と
 * E5 の AI編集キー（pta_）の両方を受け付ける:
 * - AI編集キー（pta_ 形）なら requireAiEditKey と同じ照合・制限
 * - それ以外は従来どおりチャット用キーの照合・制限
 * 既に発行済みのチャット用キーを壊さずに、AI編集キー1本でも
 * 自動返信まで賄えるようにするための移行措置。自分専用キー
 * （pte_）はどちらでも通らない。
 */
export async function requireOrganizerAiKey(
  request: Request,
  eventId: string,
): Promise<
  | {
      event: EventConfig;
      keyId: string;
      keyLabel: string;
      keyKind: 'ai-edit' | 'chat';
    }
  | { error: NextResponse }
> {
  if (parseAiEditKey(request.headers.get('X-AI-Key'))) {
    const guard = await requireAiEditKey(request, eventId);
    if ('error' in guard) return guard;
    return { ...guard, keyKind: 'ai-edit' as const };
  }
  const guard = await requireAiChatKey(request, eventId);
  if ('error' in guard) return guard;
  return { ...guard, keyKind: 'chat' as const };
}