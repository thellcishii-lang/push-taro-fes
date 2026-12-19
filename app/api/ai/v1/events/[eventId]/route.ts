// app/api/ai/v1/events/[eventId]/route.ts
// AI編集: イベントの現状まとめ（読み取り専用。初詣ベース移植 E5）。
// AI が編集を始める前に、イベントの状態・各コンテンツの件数と、
// 出店者（クーポン作成時に exhibitorId が要る）の一覧を1回で
// 把握するための入口。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { listCoupons, listExhibitors } from '@/lib/event-coupon';
import { listCampaigns } from '@/lib/event-push';
import { pickAiEventSettings } from '@/lib/event-ai-edit';
import { resolveBandDisplayName } from '@/lib/event';
import { listThreadsAwaitingAiReply } from '@/lib/event-chat-store';
import { listTimetableEntries } from '@/lib/event-timetable';
import { findOrganizerByOwnerUid } from '@/lib/organizers';

export const dynamic = 'force-dynamic';

const MAX_CHAT_AWAITING = 20;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const event = guard.event;

  const [exhibitors, coupons, campaigns, chatAwaiting, organizer, timetable] =
    await Promise.all([
      listExhibitors(eventId),
      listCoupons(eventId),
      listCampaigns(eventId),
      listThreadsAwaitingAiReply(eventId, MAX_CHAT_AWAITING),
      findOrganizerByOwnerUid(event.ownerUid),
      listTimetableEntries(eventId),
    ]);

  return NextResponse.json({
    event: {
      id: event.id,
      ...pickAiEventSettings(event),
      // クーポン上限（契約枠。読み取り専用。変更は運営側のみ）
      couponCap: event.couponCap,
      subscriberCap: event.subscriberCap,
      finalizedAt: event.finalizedAt,
    },
    visitorSettings: {
      bandDisplayName: event.bandDisplayName,
      bandDisplayNameResolved: resolveBandDisplayName(
        event.bandDisplayName,
        event.name,
      ),
      appIconUrl: event.appIconUrl,
    },
    chat: event.chat,
    // 配信チャンネル（FES固有。プッシュ作成時の channelId 指定に使う）
    channels: event.channels,
    // 会場マップ（読み取り専用。編集は管理画面で行う）
    venueMap: event.venueMap,
    pins: event.pins,
    // 有料チャットの可否判定用（FESでは常に false。集金は F7 判断）
    billingOptionEnabled: organizer?.billingOptionEnabled === true,
    counts: {
      exhibitors: exhibitors.length,
      coupons: coupons.length,
      couponsActive: coupons.filter((c) => c.active).length,
      pushScheduled: campaigns.filter((c) => c.status === 'scheduled').length,
      pushSent: campaigns.filter((c) => c.status === 'sent').length,
      pushCancelled: campaigns.filter((c) => c.status === 'cancelled').length,
      // 問い合わせチャットの返信待ち（AI自動返信の対象。最大20件まで数える）
      chatAwaitingReply: chatAwaiting.length,
      timetableEntries: timetable.length,
    },
    exhibitors: exhibitors.map((exhibitor) => ({
      id: exhibitor.id,
      name: exhibitor.name,
      email: exhibitor.email,
      hasAccessCode: exhibitor.hasAccessCode,
      // 課金未払いによる掲載停止中かどうか（クーポンの表示条件）
      billingSuspended: exhibitor.billingSuspended,
    })),
  });
}
