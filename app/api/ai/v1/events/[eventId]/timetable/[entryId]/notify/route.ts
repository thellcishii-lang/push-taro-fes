// app/api/ai/v1/events/[eventId]/timetable/[entryId]/notify/route.ts
// AI編集: タイムテーブルの変更通知プッシュ（FES固有）。
// 編集の副作用では送らず、この窓口で明示的に頼まれたときだけ送る。
// 即時送信で取り消せないため、主催者の確認（confirmed: true）が必須
// （409＋文面の要約）。文面は予定から自動生成し、通常の配信と同じ
// 仕組み（言語別トピック）で送る（管理画面の通知と同じ経路）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { getTimetableEntry, timetableChangeNotice } from '@/lib/event-timetable';
import {
  createCampaignRecord,
  executeCampaign,
  getCampaign,
  jstDateTimeString,
} from '@/lib/event-push';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function POST(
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

  const entry = await getTimetableEntry(eventId, entryId);
  if (!entry) {
    return NextResponse.json(
      {
        error:
          'その予定は見つかりません。先にタイムテーブルを取得して、idを確認してください。',
      },
      { status: 404 },
    );
  }

  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    // body 無しは未確認として扱う
  }
  const notice = timetableChangeNotice(entry);
  if (body.confirmed !== true) {
    const summary = `タイムテーブルの変更通知を送信します（タイトル：「${notice.title}」／本文：「${notice.body}」）`;
    return NextResponse.json(
      {
        error:
          '変更通知プッシュの送信は取り消せません。文面を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingNotice: notice,
        summary,
      },
      { status: 409 },
    );
  }

  try {
    const campaign = await createCampaignRecord(eventId, {
      title: notice.title,
      body: notice.body,
      kind: 'instant',
      scheduledAt: jstDateTimeString(new Date()),
      ownerUid: guard.event.ownerUid,
    });
    const result = await executeCampaign(eventId, campaign.id);
    const executed = await getCampaign(eventId, campaign.id);
    if (!result.sent) {
      return NextResponse.json(
        { error: `配信に失敗しました: ${result.reason}`, campaign: executed },
        { status: 502 },
      );
    }
    const summary = `タイムテーブルの変更通知を送信しました（「${notice.title}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'send',
      target: `timetable/${entryId}/notify`,
      summary,
    });
    return NextResponse.json({ campaign: executed, summary }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '配信に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
