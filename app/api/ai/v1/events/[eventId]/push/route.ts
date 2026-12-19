// app/api/ai/v1/events/[eventId]/push/route.ts
// AI編集: プッシュ配信の取得・予約作成（初詣ベース移植 E5）。
// - scheduledAt（JST の 'YYYY-MM-DDTHH:MM'、15分刻み・未来の時刻）を
//   付けると「予約配信」になる（管理画面の campaigns API と同じ検証）。
//   予約時刻になると event-tick が自動で送信する。
// - EVENT には下書き保存が無いため、scheduledAt は必須（即時送信は
//   push/send、確認必須）。
// 添付ファイルは AI からは扱わない（管理画面でアップロードするもの）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  createCampaignRecord,
  isFifteenMinuteSlot,
  jstDateTimeString,
  listCampaigns,
} from '@/lib/event-push';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

// 配信先チャンネル（FES固有）。未指定は全体配信。指定された場合は
// イベントに実在するチャンネルだけを許可する。
function resolveChannel(
  channels: { id: string; name: string }[],
  channelId: unknown,
): { channelId: string | null; channelName: string | null } | { error: string } {
  if (typeof channelId !== 'string' || !channelId) {
    return { channelId: null, channelName: null };
  }
  const channel = (channels ?? []).find((c) => c.id === channelId);
  if (!channel) {
    return {
      error:
        '指定されたチャンネルが見つかりません。チャンネル一覧（GET channels）で id を確認してください。',
    };
  }
  return { channelId: channel.id, channelName: channel.name };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const campaigns = await listCampaigns(eventId);
  return NextResponse.json({
    campaigns: campaigns.map((campaign) => ({
      id: campaign.id,
      title: campaign.title,
      body: campaign.body,
      kind: campaign.kind,
      status: campaign.status,
      scheduledAt: campaign.scheduledAt,
      sentAt: campaign.sentAt,
      sentCount: campaign.sentCount,
      hasAttachment: campaign.attachment !== null,
      createdAt: campaign.createdAt,
    })),
  });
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
  const title = typeof body.title === 'string' ? body.title : '';
  const pushBody = typeof body.body === 'string' ? body.body : '';
  if (!title.trim() || !pushBody.trim()) {
    return NextResponse.json(
      { error: 'タイトルと本文が必要です。両方を入力して再送してください。' },
      { status: 400 },
    );
  }
  const scheduledAt =
    typeof body.scheduledAt === 'string' ? body.scheduledAt : '';
  if (!scheduledAt) {
    return NextResponse.json(
      {
        error:
          '予約時刻（scheduledAt）が必要です。すぐに送る場合は push/send を使ってください（主催者の確認が必要です）。',
      },
      { status: 400 },
    );
  }
  if (!isFifteenMinuteSlot(scheduledAt)) {
    return NextResponse.json(
      { error: '予約時刻は15分刻み（00/15/30/45分）で指定してください' },
      { status: 400 },
    );
  }
  if (scheduledAt <= jstDateTimeString(new Date())) {
    return NextResponse.json(
      { error: '予約時刻は未来の時刻を指定してください。' },
      { status: 400 },
    );
  }

  try {
    const channel = resolveChannel(guard.event.channels, body.channelId);
    if ('error' in channel) {
      return NextResponse.json({ error: channel.error }, { status: 400 });
    }
    const campaign = await createCampaignRecord(eventId, {
      title,
      body: pushBody,
      kind: 'scheduled',
      scheduledAt,
      ownerUid: guard.event.ownerUid,
      channelId: channel.channelId,
      channelName: channel.channelName,
    });
    const summary = `プッシュの予約を作成しました（${scheduledAt} 配信：「${campaign.title}」${channel.channelName ? `・チャンネル「${channel.channelName}」宛て` : ''}）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: 'push',
      summary,
    });
    return NextResponse.json({ campaign, summary }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'プッシュの作成に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
