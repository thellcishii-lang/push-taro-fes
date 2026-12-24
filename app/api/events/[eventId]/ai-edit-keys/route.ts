// app/api/events/[eventId]/ai-edit-keys/route.ts
// AI編集キーの発行と一覧（主催者。初詣ベース移植 E5）。
// このキーは、主催者自身の AI が AI側 API（/api/ai/v1/...）を叩くための
// 認証情報。発行時（POST）のレスポンスでは、1回限り・24時間期限の
// 連携用トークン（連携URL用。lib/ai-connect-token.ts）とあわせて、
// 平文キーもこの1回だけ返す（画面は連携URLと、URLを開けない AI
// 向けの接続メッセージを発行直後だけ表示する）。
// GET ではメタ情報（ラベル・発行日時・最終利用・失効状態）だけを返す
// （平文・ハッシュは絶対に返さない）。保存はハッシュのみ
// （lib/event-ai-edit.ts）。
import { NextResponse } from 'next/server';
import { requireEventOwner } from '@/lib/event-auth';
import {
  issueAiEditKey,
  listAiEditKeys,
  normalizeAiEditKeyLabel,
} from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // ラベルなしの発行も許可するため、本文が無くてもエラーにしない
    body = {};
  }
  let label: string;
  try {
    label = normalizeAiEditKeyLabel(body.label);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '入力内容が不正です' },
      { status: 400 },
    );
  }

  const { key, connectToken, connectTokenExpiresAt, summary } =
    await issueAiEditKey(eventId, label);
  // 平文キーは発行直後のこのレスポンスでだけ返す（再表示はできない）。
  return NextResponse.json(
    { ok: true, key, connectToken, connectTokenExpiresAt, summary },
    { status: 201 },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  const keys = await listAiEditKeys(eventId);
  return NextResponse.json({ keys });
}
