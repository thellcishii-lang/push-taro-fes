// app/api/ai/v1/events/[eventId]/channels/route.ts
// AI編集: 配信チャンネル（セグメント）の取得・作成・並び替え（FES固有）。
// チャンネルはイベントドキュメントの channels 配列に持つ。保存は
// lib/event-store.ts の updateEvent（正規化つき）を通す。
// - POST（作成）と PUT の名前変更・並び替えは確認なしでできる。
// - PUT で既存チャンネルが消える変更（削除を含む）は主催者の確認
//   （confirmed: true）が必須（409＋要約）。購読者の選択が外れるため。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { getEvent, updateEvent } from '@/lib/event-store';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function finalizedBlock() {
  return NextResponse.json(
    { error: '終了処理済みのイベントは変更できません' },
    { status: 409 },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  return NextResponse.json({ channels: guard.event.channels });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  if (guard.event.finalizedAt) return finalizedBlock();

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
      channels: [...guard.event.channels, { id: '', name }],
    });
    const event = await getEvent(eventId);
    const channels = event?.channels ?? [];
    const created = channels[channels.length - 1] ?? null;
    const summary = `配信チャンネルを作成しました（「${name}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: `channels/${created?.id ?? ''}`,
      summary,
    });
    return NextResponse.json({ channel: created, channels, summary }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'チャンネルの作成に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  if (guard.event.finalizedAt) return finalizedBlock();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  if (!Array.isArray(body.channels)) {
    return NextResponse.json(
      { error: 'channels（チャンネルの配列）が必要です' },
      { status: 400 },
    );
  }
  const next = body.channels
    .filter(
      (item): item is Record<string, unknown> =>
        !!item && typeof item === 'object',
    )
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      name: typeof item.name === 'string' ? item.name : '',
    }));

  // 既存チャンネルが消える変更は削除として確認必須
  const nextIds = new Set(next.map((c) => c.id).filter(Boolean));
  const removed = guard.event.channels.filter((c) => !nextIds.has(c.id));
  if (removed.length > 0 && body.confirmed !== true) {
    const summary = `配信チャンネルを削除します（${removed
      .map((c) => `「${c.name}」`)
      .join('、')}）`;
    return NextResponse.json(
      {
        error:
          'チャンネルの削除は、そのチャンネルを選んでいる来場者の選択が外れる操作のため、主催者の確認が必要です。削除するチャンネルを主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        removedChannels: removed,
        summary,
      },
      { status: 409 },
    );
  }

  try {
    await updateEvent(eventId, { channels: next });
    const event = await getEvent(eventId);
    const channels = event?.channels ?? [];
    const summary =
      removed.length > 0
        ? `配信チャンネルを変更しました（削除: ${removed
            .map((c) => `「${c.name}」`)
            .join('、')}）`
        : `配信チャンネルを変更しました（${channels.length} 件）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: removed.length > 0 ? 'delete' : 'update',
      target: 'channels',
      summary,
    });
    return NextResponse.json({ channels, summary });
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
