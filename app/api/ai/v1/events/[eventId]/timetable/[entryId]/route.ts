// app/api/ai/v1/events/[eventId]/timetable/[entryId]/route.ts
// AI編集: タイムテーブル1件の編集・削除（FES固有）。
// - 編集（PATCH）は確認なしでできる。時刻・ステージ・タイトル・
//   日付の変更は「変更されました」フラグが立つ（lib 側の仕様）。
//   変更通知プッシュは編集では自動で送らない（notify で別途送る）。
// - 削除（DELETE）は主催者の確認（confirmed: true）が必須（409＋要約）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  deleteTimetableEntry,
  getTimetableEntry,
  updateTimetableEntry,
  type TimetableEntryInput,
} from '@/lib/event-timetable';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function notFound() {
  return NextResponse.json(
    {
      error:
        'その予定は見つかりません。先にタイムテーブルを取得して、idを確認してください。',
    },
    { status: 404 },
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ eventId: string; entryId: string }> },
) {
  const { eventId, entryId } = await params;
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
  const patch: Partial<TimetableEntryInput> = {};
  for (const key of ['date', 'stage', 'startTime', 'endTime', 'title', 'note'] as const) {
    if (typeof body[key] === 'string') patch[key] = body[key] as string;
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: '変更項目がありません' }, { status: 400 });
  }

  try {
    const entry = await updateTimetableEntry(eventId, entryId, patch);
    if (!entry) return notFound();
    const summary = `タイムテーブルの予定を変更しました（${entry.date} ${entry.startTime}〜${entry.endTime} ${entry.stage}：「${entry.title}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'update',
      target: `timetable/${entryId}`,
      summary,
    });
    return NextResponse.json({ entry, summary });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '予定の変更に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string; entryId: string }> },
) {
  const { eventId, entryId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  const existing = await getTimetableEntry(eventId, entryId);
  if (!existing) return notFound();

  let confirmed = new URL(request.url).searchParams.get('confirmed') === 'true';
  if (!confirmed) {
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') {
        confirmed = (parsed as Record<string, unknown>).confirmed === true;
      }
    } catch {
      // body 無しは未確認として扱う
    }
  }
  if (!confirmed) {
    const summary = `タイムテーブルの予定を削除します（${existing.date} ${existing.startTime}〜${existing.endTime} ${existing.stage}：「${existing.title}」）`;
    return NextResponse.json(
      {
        error:
          '予定の削除は取り消せません。削除する予定の内容を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingEntry: existing,
        summary,
      },
      { status: 409 },
    );
  }

  const deleted = await deleteTimetableEntry(eventId, entryId);
  if (!deleted) return notFound();
  const summary = `タイムテーブルの予定を削除しました（${existing.date} ${existing.startTime}〜${existing.endTime} ${existing.stage}：「${existing.title}」）`;
  await recordAiEditLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    action: 'delete',
    target: `timetable/${entryId}`,
    summary,
  });
  return NextResponse.json({ ok: true, entry: existing, summary });
}
