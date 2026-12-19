// app/api/ai/v1/events/[eventId]/channels/[channelId]/route.ts
// AI編集: 配信チャンネル1件の名前変更・削除（FES固有）。
// - 名前変更（PUT）は確認なしでできる（id は変えない）。
// - 削除（DELETE）は、そのチャンネルを選んでいる来場者の選択が
//   外れるため主催者の確認（confirmed: true）が必須（409＋要約）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { getEvent, updateEvent } from '@/lib/event-store';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function notFound() {
  return NextResponse.json(
    {
      error:
        'そのチャンネルは見つかりません。先にチャンネル一覧を取得して、idを確認してください。',
    },
    { status: 404 },
  );
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ eventId: string; channelId: string }> },
) {
  const { eventId, channelId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }
  const existing = guard.event.channels.find((c) => c.id === channelId);
  if (!existing) return notFound();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return NextResponse.json(
      { error: 'チャンネルの名前が必要です' },
      { status: 400 },
    );
  }

  try {
    await updateEvent(eventId, {
      channels: guard.event.channels.map((c) =>
        c.id === channelId ? { ...c, name } : c,
      ),
    });
    const event = await getEvent(eventId);
    const summary = `配信チャンネルの名前を変更しました（「${existing.name}」→「${name}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'update',
      target: `channels/${channelId}`,
      summary,
    });
    return NextResponse.json({
      channel: { id: channelId, name },
      channels: event?.channels ?? [],
      summary,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'チャンネルの変更に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string; channelId: string }> },
) {
  const { eventId, channelId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }
  const existing = guard.event.channels.find((c) => c.id === channelId);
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
    const summary = `配信チャンネルを削除します（「${existing.name}」）`;
    return NextResponse.json(
      {
        error:
          'チャンネルの削除は、そのチャンネルを選んでいる来場者の選択が外れる操作のため、主催者の確認が必要です。削除するチャンネルを主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingChannel: existing,
        summary,
      },
      { status: 409 },
    );
  }

  try {
    await updateEvent(eventId, {
      channels: guard.event.channels.filter((c) => c.id !== channelId),
    });
    const event = await getEvent(eventId);
    const summary = `配信チャンネルを削除しました（「${existing.name}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'delete',
      target: `channels/${channelId}`,
      summary,
    });
    return NextResponse.json({
      ok: true,
      channel: existing,
      channels: event?.channels ?? [],
      summary,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'チャンネルの削除に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
