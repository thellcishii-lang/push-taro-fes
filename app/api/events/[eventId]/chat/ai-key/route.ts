// app/api/events/[eventId]/chat/ai-key/route.ts
// チャット用 AI キーの発行・一覧・失効（主催者のみ）。
// キーは発行時に1回だけ平文を返し、保存はハッシュだけ
// （lib/chat-ai-key.ts）。主催者はこのキーを自分の AI に渡し、
// AI は /api/ai/v1/events/{eventId}/chat/... で問い合わせへ
// 自動返信する。
import { NextResponse } from 'next/server';
import { requireEventOwner } from '@/lib/event-auth';
import {
  issueAiChatKey,
  listAiChatKeys,
  normalizeAiChatKeyLabel,
  revokeAiChatKey,
} from '@/lib/chat-ai-key';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;
  const keys = await listAiChatKeys(eventId);
  return NextResponse.json({ keys });
}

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
    body = {};
  }
  let label: string;
  try {
    label = normalizeAiChatKeyLabel(body.label);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : '入力内容が不正です',
      },
      { status: 400 },
    );
  }
  const { key, summary } = await issueAiChatKey(eventId, label);
  return NextResponse.json({ key, summary }, { status: 201 });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です' },
      { status: 400 },
    );
  }
  const keyId = typeof body.keyId === 'string' ? body.keyId : '';
  if (!keyId) {
    return NextResponse.json(
      { error: 'キーが指定されていません' },
      { status: 400 },
    );
  }
  const revoked = await revokeAiChatKey(eventId, keyId);
  if (!revoked) {
    return NextResponse.json(
      { error: 'キーが見つかりません' },
      { status: 404 },
    );
  }
  return NextResponse.json({ revoked: true });
}
