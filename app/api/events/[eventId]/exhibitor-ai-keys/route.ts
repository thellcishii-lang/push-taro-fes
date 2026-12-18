// app/api/events/[eventId]/exhibitor-ai-keys/route.ts
// 出店者の自分専用AIキー: 自分の画面（消込画面）からの発行・一覧。
// 実行できるのは出店者セッションだけ（自分の分のみ）。
// キーの平文は発行直後のレスポンスで一度だけ返す（再表示できない）。
// 権限は自分のレコードだけに限定される（lib/exhibitor-ai-key.ts）。
import { NextResponse } from 'next/server';
import { requireEventExhibitor } from '@/lib/event-auth';
import {
  issueExhibitorAiKey,
  listExhibitorAiKeys,
  normalizeExhibitorAiKeyLabel,
} from '@/lib/exhibitor-ai-key';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventExhibitor(request, eventId);
  if ('error' in guard) return guard.error;
  const keys = await listExhibitorAiKeys(eventId, guard.exhibitor.id);
  return NextResponse.json({ keys });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireEventExhibitor(request, eventId);
  if ('error' in guard) return guard.error;

  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    // ラベル無しの発行も許可する（形式エラーにはしない）
    body = {};
  }
  let label: string;
  try {
    label = normalizeExhibitorAiKeyLabel(body.label);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : 'キーの名前の形式が不正です',
      },
      { status: 400 },
    );
  }
  const issued = await issueExhibitorAiKey(eventId, guard.exhibitor.id, label);
  // 平文キーはこの一度だけ返す。画面側は接続メッセージとして
  // その場で表示し、保存はしない。
  return NextResponse.json(
    { keyId: issued.summary.id, key: issued.key },
    { status: 201 },
  );
}
