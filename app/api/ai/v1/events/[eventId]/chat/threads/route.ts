// app/api/ai/v1/events/[eventId]/chat/threads/route.ts
// 主催者の AI 向け: 返信待ちの問い合わせ（来場者↔主催者）一覧。
// 認証は AI編集キー（pta_）と従来のチャット用キー（ptc_）の両方を
// 受け付ける（requireOrganizerAiKey。E5 で AI編集キーへ寄せた）。
//
// AI は定期的にここを見て、答えられるものには reply で返し、
// 答えられないものは reply の escalate で主催者へ回す（回した
// スレッドは返信待ちから外れ、主催者の画面に未読として残る）。
// 回答の材料（context）として、イベントの基本情報・お知らせ・
// 出店者とクーポンの一覧を一緒に返す（いずれも公開情報だけ。
// 来場者の個人情報は渡さない）。
import { NextResponse } from 'next/server';
import { requireOrganizerAiKey } from '@/lib/event-auth';
import { listThreadsAwaitingAiReply } from '@/lib/event-chat-store';
import { buildNotices, listCampaigns } from '@/lib/event-push';
import { listCoupons, listExhibitors } from '@/lib/event-coupon';

export const dynamic = 'force-dynamic';

const MAX_THREADS = 20;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireOrganizerAiKey(request, eventId);
  if ('error' in guard) return guard.error;
  const event = guard.event;

  if (!event.chat.aiAutoReply) {
    return NextResponse.json({
      autoReplyEnabled: false,
      threads: [],
      context: null,
      guidance:
        '自動返信がオフになっています。主催者に管理画面（チャット設定）で「AIの自動返信」をオンにしてもらってください。',
    });
  }

  const [threads, campaigns, exhibitors, coupons] = await Promise.all([
    listThreadsAwaitingAiReply(eventId, MAX_THREADS),
    listCampaigns(eventId),
    listExhibitors(eventId),
    listCoupons(eventId),
  ]);

  const notices = buildNotices(campaigns, 'ja', event.defaultLocale, 20).map(
    (notice) => ({
      title: notice.title,
      body: notice.body,
      sentAt: notice.sentAt,
    }),
  );

  const exhibitorNames = new Map(exhibitors.map((e) => [e.id, e.name]));
  const context = {
    event: {
      name: event.name,
      startDate: event.startDate,
      endDate: event.endDate,
      links: event.links,
    },
    notices,
    exhibitors: exhibitors.map((exhibitor) => ({
      name: exhibitor.name,
      coupons: coupons
        .filter((coupon) => coupon.exhibitorId === exhibitor.id && coupon.active)
        .map((coupon) => ({
          title: coupon.title,
          description: coupon.description,
        })),
    })),
    exhibitorNames: Object.fromEntries(exhibitorNames),
  };

  return NextResponse.json({
    autoReplyEnabled: true,
    threads: threads.map((thread) => ({
      threadId: thread.id,
      lastMessageText: thread.lastMessageText,
      lastMessageAt: thread.lastMessageAt,
      unread: thread.unreadForOrganizer,
    })),
    context,
    guidance:
      '答えられる問い合わせには POST /threads/{threadId}/reply で返信してください。材料に無い内容・判断がつかない内容は返信せず、reply に escalate: true を送って主催者へ回してください。',
  });
}
