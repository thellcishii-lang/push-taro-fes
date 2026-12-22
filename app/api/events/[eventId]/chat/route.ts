// app/api/events/[eventId]/chat/route.ts
// 来場者向けチャットのサマリー（認証必須）。
// 来場者画面のチャットボタン／チャット画面が最初に読む:
// - チャットの出し方（マスター・表示・機能オンオフ）
// - 自分の問い合わせスレッド（未読数つき）
// - 出店者ごとのチャット可否（有料モードの有効化フラグと掲載停止を反映）
// - お客さん同士のスレッドと友達関係（イベントの外の会話もここへ集約）
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { EVENT_SUBCOLLECTIONS } from '@/lib/event';
import { memberIdFromRequest } from '@/lib/event-member-auth';
import { getEvent } from '@/lib/event-store';
import { listExhibitors } from '@/lib/event-coupon';
import { eventChatVisible } from '@/lib/event-chat-settings';
import {
  SITE_OPEN_ROOM_ID,
  shopChatAvailable,
  shopOpenChatAvailable,
} from '@/lib/event-chat';
import {
  getChatProfileIconUrl,
  getExhibitorChatActive,
  listOpenChatMessages,
  listThreadsForMember,
} from '@/lib/event-chat-store';
import { resolveChatIdentity } from '@/lib/member-chat';
import { listMemberChatThreadsForMember } from '@/lib/member-chat-store';
import { buildMemberChatThreadView } from '@/lib/member-chat-view';
import { resolveMemberDisplayNames } from '@/lib/member-display-name';
import {
  ensureMemberFriendSettings,
  getMemberFriendSettings,
  listBlockedOtherMemberIds,
  listMemberFriendBlocks,
  listMemberFriendships,
} from '@/lib/member-friend-store';
import {
  buildMemberFriendBlockView,
  buildMemberFriendView,
} from '@/lib/member-friend-view';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const event = await getEvent(eventId);
  if (!event) {
    return NextResponse.json(
      { error: 'イベントが見つかりません' },
      { status: 404 },
    );
  }
  const chat = event.chat;

  // ブロック関係の相手は、プレビュー・友達・1対1のいずれにも出さない
  const identity = resolveChatIdentity(auth.memberId);
  const blockedOthers = identity
    ? await listBlockedOtherMemberIds(identity.identityKey)
    : new Set<string>();

  const [threads, exhibitors] = await Promise.all([
    listThreadsForMember(eventId, auth.memberId),
    listExhibitors(eventId),
  ]);

  const shops = await Promise.all(
    exhibitors.map(async (exhibitor) => {
      const active =
        chat.shopMode === 'paid'
          ? await getExhibitorChatActive(eventId, exhibitor.id)
          : false;
      // 掲載停止中（出店者課金の未払い確定）の店はチャットも止める
      const suspended = exhibitor.billingSuspended;
      const openAvailable =
        !suspended && shopOpenChatAvailable(chat, active);
      // トーク一覧の「新着順」に使う、その店のオープンチャットの最新発言
      // （ブロック相手の発言はプレビューにも出さない）
      const latestOpen = openAvailable
        ? (
            await listOpenChatMessages(eventId, exhibitor.id, { limit: 50 })
          ).find((message) => !blockedOthers.has(message.memberId))
        : undefined;
      return {
        exhibitorId: exhibitor.id,
        name: exhibitor.name,
        comment: exhibitor.chatComment,
        iconUrl: exhibitor.chatIconUrl,
        inquiryAvailable: !suspended && shopChatAvailable(chat, active),
        openAvailable,
        openLastMessageText: latestOpen?.text ?? '',
        openLastMessageAt: latestOpen?.createdAt ?? '',
      };
    }),
  );

  // トーク一覧（ハブ）用の追加情報: 全体ルームの最新発言。
  // ハブは行を最新活動順に並べるため、ここでまとめて返す。
  const siteRoomAvailable = chat.enabled && chat.openEnabled;
  const latestSiteOpen = siteRoomAvailable
    ? (
        await listOpenChatMessages(eventId, SITE_OPEN_ROOM_ID, { limit: 50 })
      ).find((message) => !blockedOthers.has(message.memberId))
    : undefined;

  const exhibitorNames = new Map(exhibitors.map((e) => [e.id, e.name]));
  const threadViews = threads.map((thread) => ({
    id: thread.id,
    pairType: thread.pairType,
    exhibitorId: thread.exhibitorId,
    exhibitorName: thread.exhibitorId
      ? (exhibitorNames.get(thread.exhibitorId) ?? '')
      : null,
    status: thread.status,
    lastMessageText: thread.lastMessageText,
    lastSender: thread.lastSender,
    lastMessageAt: thread.lastMessageAt,
    unread: thread.unreadForMember,
  }));

  // 登録済みかどうか（投稿可否の目安として画面側が使う）
  const subscriberSnap = await db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(auth.memberId)
    .get();

  // 自分のチャットアイコン（アイコン変更欄の現在値表示用）
  const myIconUrl = await getChatProfileIconUrl(eventId, auth.memberId);
  // 自分の表示名（設定画面の現在値表示用。正本で解決する）
  const myName =
    (await resolveMemberDisplayNames(eventId, [auth.memberId])).get(
      auth.memberId,
    ) ?? '';

  // お客さん同士のチャット（イベントの外にあるスレッド）。
  // ハブから入れるようにここへ含める。イベントが終わっても残る会話で、
  // 未読はバッジの合計にも数える（本人のチャットは全部ここに出る作法）。
  const memberThreads = identity
    ? (
        await Promise.all(
          (
            await listMemberChatThreadsForMember(identity.identityKey)
          ).map((thread) =>
            buildMemberChatThreadView(thread, identity.identityKey),
          ),
        )
      ).filter(
        (view): view is NonNullable<typeof view> =>
          view !== null && !blockedOthers.has(view.otherMemberId),
      )
    : [];
  const memberUnread = memberThreads.reduce(
    (sum, t) => sum + t.unread,
    0,
  );

  // 友達（QR 即接続・全体チャットからの申請）。設定の既定は
  // 申請を受けない。QR コードは参加登録済みの本人にだけ発行する。
  const friendSettings = identity
    ? subscriberSnap.exists
      ? await ensureMemberFriendSettings(identity.identityKey)
      : await getMemberFriendSettings(identity.identityKey)
    : { acceptRequests: false, friendCode: '' };
  const threadIdByOtherMemberId = new Map(
    memberThreads.map((thread) => [thread.otherMemberId, thread.id]),
  );
  const friendViews = identity
    ? (
        await Promise.all(
          (await listMemberFriendships(identity.identityKey)).map(
            (friendship) =>
              buildMemberFriendView(
                friendship,
                identity.identityKey,
                threadIdByOtherMemberId,
              ),
          ),
        )
      ).filter(
        (view): view is NonNullable<typeof view> =>
          view !== null && !blockedOthers.has(view.otherMemberId),
      )
    : [];
  // ブロック一覧（自分がブロックしている相手だけ）
  const blockedMembers = identity
    ? (
        await Promise.all(
          (await listMemberFriendBlocks(identity.identityKey)).map((block) =>
            buildMemberFriendBlockView(block, identity.identityKey),
          ),
        )
      ).filter((view) => view !== null)
    : [];
  const friends = friendViews.filter((view) => view.status === 'accepted');
  const friendRequests = friendViews.filter(
    (view) => view.status === 'pending' && !view.outgoing,
  );
  const outgoingFriendRequests = friendViews.filter(
    (view) => view.status === 'pending' && view.outgoing,
  );

  return NextResponse.json({
    chat: {
      enabled: chat.enabled,
      inquiryEnabled: chat.inquiryEnabled,
      openEnabled: chat.openEnabled,
      shopMode: chat.shopMode,
      shopOpenEnabled: chat.shopOpenEnabled,
    },
    visible: eventChatVisible(chat),
    registered: subscriberSnap.exists,
    threads: threadViews,
    memberThreads,
    friendSettings: {
      acceptRequests: friendSettings.acceptRequests,
      friendCode: friendSettings.friendCode,
    },
    friends,
    friendRequests,
    outgoingFriendRequests,
    blockedMembers,
    friendRequestCount: friendRequests.length,
    totalUnread:
      threadViews.reduce((sum, t) => sum + t.unread, 0) +
      memberUnread +
      friendRequests.length,
    shops,
    siteRoom: {
      roomId: SITE_OPEN_ROOM_ID,
      available: siteRoomAvailable,
      lastMessageText: latestSiteOpen?.text ?? '',
      lastMessageAt: latestSiteOpen?.createdAt ?? '',
    },
    // トーク一覧（ハブ）用: 主催者のひとこと
    organizerComment: chat.organizerComment,
    organizerIconUrl: chat.organizerIconUrl,
    myIconUrl,
    myName,
  });
}
