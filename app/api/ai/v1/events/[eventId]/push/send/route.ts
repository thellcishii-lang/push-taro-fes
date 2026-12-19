// app/api/ai/v1/events/[eventId]/push/send/route.ts
// AI編集: プッシュの即時送信（初詣ベース移植 E5）。
// 管理画面の即時配信とまったく同じ経路
// （createCampaignRecord(kind='instant') → executeCampaign）をそのまま使う。
// 送信は取り消せないため、主催者の確認（body の confirmed: true）が
// 無ければ実行しない。AI はタイトル・本文を主催者に提示して確認を
// 取り、confirmed: true で再送する。
// 添付ファイルは AI からは扱わない（管理画面でアップロードするもの）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  createCampaignRecord,
  executeCampaign,
  getCampaign,
  jstDateTimeString,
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

  if (body.confirmed !== true) {
    const summary = `プッシュを即時送信します（「${title.trim()}」）`;
    return NextResponse.json(
      {
        error:
          'プッシュの即時送信は取り消せないため、主催者の確認が必要です。タイトル・本文を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingPush: { title, body: pushBody, channelId: typeof body.channelId === 'string' ? body.channelId : null },
        summary,
      },
      { status: 409 },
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
      kind: 'instant',
      scheduledAt: jstDateTimeString(new Date()),
      ownerUid: guard.event.ownerUid,
      channelId: channel.channelId,
      channelName: channel.channelName,
    });
    const result = await executeCampaign(eventId, campaign.id);
    const executed = await getCampaign(eventId, campaign.id);
    if (!result.sent) {
      return NextResponse.json(
        {
          error: `配信に失敗しました: ${result.reason}`,
          campaign: executed,
        },
        { status: 502 },
      );
    }
    const summary = `プッシュを即時送信しました（「${executed?.title ?? campaign.title}」・送信時点の購読者${result.sentCount}人）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'send',
      target: 'push',
      summary,
    });
    return NextResponse.json({ campaign: executed, summary }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'プッシュの送信に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
