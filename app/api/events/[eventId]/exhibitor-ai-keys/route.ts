// app/api/events/[eventId]/exhibitor-ai-keys/route.ts
// 出店者の自分専用AIキー: 自分の画面（消込画面）からの発行・一覧。
// 実行できるのは出店者セッションだけ（自分の分のみ）。
// 発行直後のレスポンスでは、1回限り・24時間期限の連携用トークン
// （連携URL用）とあわせて、平文キーもこの1回だけ返す（画面は
// 連携URLと、URLを開けない AI 向けの接続メッセージを発行直後だけ
// 表示する）。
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
  // 平文キーは発行直後のこのレスポンスでだけ返す（再表示はできない）。
  // 画面側は連携URLと接続メッセージをその場で表示し、コピーしたら
  // 表示を消す（保存はしない）。
  return NextResponse.json(
    {
      keyId: issued.summary.id,
      key: issued.key,
      connectToken: issued.connectToken,
      connectTokenExpiresAt: issued.connectTokenExpiresAt,
    },
    { status: 201 },
  );
}
