// app/api/ai/v1/events/[eventId]/push/[campaignId]/route.ts
// AI編集: プッシュ配信の取消（予約中）と削除（取消済み・失敗）。
// - 予約中: 取消（status='cancelled'）にする。削除は取消後の再送で。
// - 取消済み・失敗: ドキュメントごと削除する。
// - 送信中・送信済み: 履歴として残るため取消・削除ともできない（409）。
// どちらも取り消せない操作のため、主催者の確認
// （body の confirmed: true）が無ければ実行しない。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  cancelCampaign,
  deleteCampaign,
  evaluateCampaignRemoval,
  getCampaign,
} from '@/lib/event-push';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string; campaignId: string }> },
) {
  const { eventId, campaignId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  const campaign = await getCampaign(eventId, campaignId);
  if (!campaign) {
    return NextResponse.json(
      {
        error:
          'その配信は見つかりません。先にプッシュの一覧を取得して、idを確認してください。',
      },
      { status: 404 },
    );
  }
  const removal = evaluateCampaignRemoval(campaign.status);
  if (removal === 'blocked') {
    return NextResponse.json(
      {
        error: '送信済みの配信は履歴として残るため、削除も取消もできません。',
      },
      { status: 409 },
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await request.json();
    if (parsed && typeof parsed === 'object') {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // body は任意。確認が無ければ下で止める。
  }
  if (body.confirmed !== true) {
    const summary =
      removal === 'cancel'
        ? `予約配信を取り消します（「${campaign.title}」・${campaign.scheduledAt ?? ''} 配信予定）`
        : `配信を削除します（「${campaign.title}」）`;
    return NextResponse.json(
      {
        error:
          removal === 'cancel'
            ? '予約配信の取消は主催者の確認が必要です。配信の内容（タイトル・予約時刻）を主催者に提示して確認を取り、confirmed: true を付けて再送してください。'
            : '配信の削除は主催者の確認が必要です。配信の内容（タイトル）を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingCampaign: {
          id: campaign.id,
          title: campaign.title,
          status: campaign.status,
          scheduledAt: campaign.scheduledAt,
        },
        summary,
      },
      { status: 409 },
    );
  }

  try {
    if (removal === 'cancel') {
      const cancelled = await cancelCampaign(eventId, campaignId);
      const summary = `予約配信を取り消しました（「${cancelled.title}」）`;
      await recordAiEditLog(eventId, {
        keyId: guard.keyId,
        keyLabel: guard.keyLabel,
        action: 'delete',
        target: 'push',
        summary,
      });
      return NextResponse.json({ campaign: cancelled, summary });
    }
    const deleted = await deleteCampaign(eventId, campaignId);
    const summary = `配信を削除しました（「${deleted.title}」）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'delete',
      target: 'push',
      summary,
    });
    return NextResponse.json({ ok: true, summary });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '配信の削除に失敗しました。時間をおいて再試行してください。',
      },
      { status: 409 },
    );
  }
}
