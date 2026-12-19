// app/api/ai/v1/events/[eventId]/timetable/route.ts
// AI編集: タイムテーブルの取得・作成（FES固有）。
// 保存は lib/event-timetable.ts を通す（検証はそちら側）。
// 作成・編集で変更通知プッシュは自動では送らない（通知は
// timetable/{entryId}/notify で、明示的に頼まれたときだけ確認つきで送る）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  createTimetableEntry,
  listTimetableEntries,
  type TimetableEntryInput,
} from '@/lib/event-timetable';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function readInput(body: Record<string, unknown>): TimetableEntryInput {
  return {
    date: typeof body.date === 'string' ? body.date : '',
    stage: typeof body.stage === 'string' ? body.stage : '',
    startTime: typeof body.startTime === 'string' ? body.startTime : '',
    endTime: typeof body.endTime === 'string' ? body.endTime : '',
    title: typeof body.title === 'string' ? body.title : '',
    note: typeof body.note === 'string' ? body.note : '',
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const entries = await listTimetableEntries(eventId);
  return NextResponse.json({ entries });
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

  try {
    const entry = await createTimetableEntry(eventId, readInput(body));
    const summary = `タイムテーブルに予定を追加しました（${entry.date} ${entry.startTime}〜${entry.endTime} ${entry.stage}：「${entry.title}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: `timetable/${entry.id}`,
      summary,
    });
    return NextResponse.json({ entry, summary }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '予定の作成に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
