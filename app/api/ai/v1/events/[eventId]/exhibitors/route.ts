// app/api/ai/v1/events/[eventId]/exhibitors/route.ts
// AI編集: 出店者の一覧と登録（初詣ベース移植 E5）。
// 登録は管理画面とまったく同じ経路（registerExhibitor）を通す:
// アクセスコード（ログインパスワード）が発行され、出店者のメール
// アドレス宛てに送信される。コード自体はレスポンスに含めない
// （メールでのみ出店者に渡る）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { listExhibitors, type EventExhibitor } from '@/lib/event-coupon';
import {
  ExhibitorAccessError,
  registerExhibitor,
} from '@/lib/exhibitor-access';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export function toAiExhibitor(exhibitor: EventExhibitor) {
  return {
    id: exhibitor.id,
    name: exhibitor.name,
    email: exhibitor.email,
    hasAccessCode: exhibitor.hasAccessCode,
    lang: exhibitor.lang,
    billingSuspended: exhibitor.billingSuspended,
    chatActive: exhibitor.chatActive,
    imageUrl: exhibitor.imageUrl,
    lpPage: exhibitor.lpPage,
    pageStyle: exhibitor.pageStyle,
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const exhibitors = await listExhibitors(eventId);
  return NextResponse.json({ exhibitors: exhibitors.map(toAiExhibitor) });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  const name = typeof body.name === 'string' ? body.name : '';
  if (!name.trim()) {
    return NextResponse.json(
      { error: '出店者名が必要です。入力して再送してください。' },
      { status: 400 },
    );
  }
  const email = typeof body.email === 'string' ? body.email : '';

  try {
    const result = await registerExhibitor({
      eventId,
      name,
      email,
      eventName: guard.event.name,
    });
    const exhibitors = await listExhibitors(eventId);
    const exhibitor = exhibitors.find((e) => e.id === result.exhibitorId);
    const summary = `出店者を登録しました（「${name.trim()}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: 'exhibitors',
      summary,
    });
    return NextResponse.json(
      {
        exhibitor: exhibitor
          ? toAiExhibitor(exhibitor)
          : { id: result.exhibitorId },
        mailSent: result.mailSent,
        summary,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { error: '出店者の登録に失敗しました。時間をおいて再試行してください。' },
      { status: 500 },
    );
  }
}
