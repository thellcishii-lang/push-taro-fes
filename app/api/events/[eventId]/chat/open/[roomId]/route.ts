// app/api/events/[eventId]/chat/open/[roomId]/route.ts
// オープンチャット（公開ルーム）: 取得（GET・認証なし）と投稿（POST）。
// roomId は 'site'（サイト全体）か出店者 ID（その店のルーム）。
// 投稿は登録済みの端末だけ。非表示の発言は GET に出さない。
import { NextResponse } from 'next/server';
import { db } from '@/lib/firebase-admin';
import { EVENT_SUBCOLLECTIONS } from '@/lib/event';
import { memberIdFromRequest } from '@/lib/event-member-auth';
import { getEvent } from '@/lib/event-store';
import { getExhibitor } from '@/lib/event-coupon';
import type { EventChatSettings } from '@/lib/event-chat-settings';
import {
  SITE_OPEN_ROOM_ID,
  chatPushPreview,
  exhibitorChatUrl,
  normalizeChatMessageInput,
  normalizeChatName,
  notifyOperatorOfChatMessage,
  organizerChatUrl,
  shopOpenChatAvailable,
} from '@/lib/event-chat';
import {
  consumeChatPostQuota,
  getChatProfileIconUrl,
  getExhibitorChatActive,
  listOpenChatMessages,
  postOpenChatMessage,
} from '@/lib/event-chat-store';
import { memberPairThreadId } from '@/lib/member-chat';
import {
  getMemberFriendAcceptRequestsMap,
  getMemberFriendStates,
  listBlockedOtherMemberIds,
} from '@/lib/member-friend-store';
import {
  recordMemberDisplayName,
  resolveMemberDisplayNames,
} from '@/lib/member-display-name';

export const dynamic = 'force-dynamic';

/** そのルームが今使えるか（設定＋出店者の有効化フラグ）。 */
async function roomAvailable(
  eventId: string,
  roomId: string,
  chat: EventChatSettings,
): Promise<boolean> {
  if (!chat.enabled) return false;
  if (roomId === SITE_OPEN_ROOM_ID) return chat.openEnabled;
  const exhibitor = await getExhibitor(eventId, roomId);
  if (!exhibitor || exhibitor.billingSuspended) return false;
  const active = await getExhibitorChatActive(eventId, roomId);
  return shopOpenChatAvailable(chat, active);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string; roomId: string }> },
) {
  const { eventId, roomId } = await params;
  const event = await getEvent(eventId);
  if (!event) {
    return NextResponse.json(
      { error: 'イベントが見つかりません' },
      { status: 404 },
    );
  }
  const available = await roomAvailable(eventId, roomId, event.chat);
  if (!available) {
    return NextResponse.json(
      { error: 'このチャットは現在利用できません' },
      { status: 403 },
    );
  }
  // 自分の発言を判別するため、トークンがあれば任意で memberId を引く
  // （無くても・壊れていても公開取得としては続行する）。
  const optionalAuth = await memberIdFromRequest(request);
  const viewerMemberId = 'memberId' in optionalAuth ? optionalAuth.memberId : null;
  const exhibitor =
    roomId === SITE_OPEN_ROOM_ID ? null : await getExhibitor(eventId, roomId);
  const allMessages = await listOpenChatMessages(eventId, roomId);
  // ブロック関係の相手の発言は出さない（どちらがブロックしていても
  // 互いに見えない）。申請の操作も発言ごと消える。
  const blockedOthers = viewerMemberId
    ? await listBlockedOtherMemberIds(viewerMemberId)
    : new Set<string>();
  const messages = allMessages.filter(
    (message) => !blockedOthers.has(message.memberId),
  );
  // 全体チャットでは、発言者を押して友達申請できる。投稿者 memberId は
  // 出さず、自分から見た関係状態だけを付ける。
  const friendStates =
    viewerMemberId && roomId === SITE_OPEN_ROOM_ID
      ? await getMemberFriendStates(
          viewerMemberId,
          messages.map((message) => message.memberId),
        )
      : new Map();
  const acceptRequestsByMemberId =
    viewerMemberId && roomId === SITE_OPEN_ROOM_ID
      ? await getMemberFriendAcceptRequestsMap(
          messages
            .map((message) => message.memberId)
            .filter(
              (memberId) =>
                memberId &&
                memberId !== viewerMemberId &&
                (friendStates.get(memberId) ?? 'none') === 'none',
            ),
        )
      : new Map<string, boolean>();
  // 名前は正本（ポータルプロフィール→チャットプロフィール）で解決し、
  // 名前変更が過去の発言にも反映されるようにする
  const displayNames = await resolveMemberDisplayNames(
    eventId,
    messages.map((message) => message.memberId),
  );
  return NextResponse.json({
    roomId,
    exhibitorName: exhibitor?.name ?? null,
    messages: messages.map((message) => {
      const mine =
        viewerMemberId !== null && message.memberId === viewerMemberId;
      const state = mine
        ? 'self'
        : (friendStates.get(message.memberId) ?? 'none');
      const displayName = displayNames.get(message.memberId) || message.name;
      return {
        id: message.id,
        name: displayName,
        senderName: displayName,
        posterIconUrl: message.posterIconUrl,
        text: message.text,
        imageUrl: message.imageUrl,
        translations: message.translations,
        mine,
        friendState:
          roomId !== SITE_OPEN_ROOM_ID || !viewerMemberId || !message.memberId
            ? null
            : state === 'none' &&
                acceptRequestsByMemberId.get(message.memberId) !== true
              ? 'requests-off'
              : state,
        friendThreadId:
          viewerMemberId && state === 'accepted'
            ? memberPairThreadId(viewerMemberId, message.memberId)
            : null,
        createdAt: message.createdAt,
      };
    }),
  });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string; roomId: string }> },
) {
  const { eventId, roomId } = await params;
  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const event = await getEvent(eventId);
  if (!event) {
    return NextResponse.json(
      { error: 'イベントが見つかりません' },
      { status: 404 },
    );
  }
  if (event.status === 'ended' || event.finalizedAt) {
    return NextResponse.json(
      { error: 'イベントは終了しました' },
      { status: 403 },
    );
  }
  const available = await roomAvailable(eventId, roomId, event.chat);
  if (!available) {
    return NextResponse.json(
      { error: 'このチャットは現在利用できません' },
      { status: 403 },
    );
  }
  const subscriberSnap = await db
    .collection('events')
    .doc(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(auth.memberId)
    .get();
  if (!subscriberSnap.exists) {
    return NextResponse.json(
      { error: '参加登録が完了していません' },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です' },
      { status: 400 },
    );
  }
  let input;
  let name: string;
  try {
    input = normalizeChatMessageInput(body);
    name = normalizeChatName(body.name);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '入力が不正です' },
      { status: 400 },
    );
  }

  const quota = await consumeChatPostQuota(eventId, auth.memberId);
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: '投稿が続いています。少し待ってから送ってください。',
        retryAfterSeconds: quota.retryAfterSeconds,
      },
      { status: 429 },
    );
  }

  // 名前入力は正本へ書き戻し、友達一覧などへも反映させる
  await recordMemberDisplayName({ eventId, memberId: auth.memberId, name });

  // 投稿者のチャットアイコンはプロフィールから引き、発言に控える
  const posterIconUrl = await getChatProfileIconUrl(eventId, auth.memberId);
  const message = await postOpenChatMessage(eventId, {
    roomId,
    memberId: auth.memberId,
    name,
    text: input.text,
    imageUrl: input.imageUrl,
    posterIconUrl,
  });
  // ルームの持ち主（出店者／主催者）が閉じていても気づけるよう知らせる。
  // 来場者全員への一斉送信はしない（公開ルームの性質上、持ち主だけ）。
  const openPush = {
    title: `${name || '来場者さま'}｜オープンチャットに投稿がありました`,
    body: chatPushPreview(input.text, input.imageUrl),
  };
  if (roomId === SITE_OPEN_ROOM_ID) {
    await notifyOperatorOfChatMessage(eventId, { kind: 'organizer' }, {
      ...openPush,
      url: organizerChatUrl(eventId),
    });
  } else {
    await notifyOperatorOfChatMessage(
      eventId,
      { kind: 'exhibitor', exhibitorId: roomId },
      { ...openPush, url: exhibitorChatUrl(eventId) },
    );
  }
  return NextResponse.json({
    message: {
      id: message.id,
      name: message.name,
      senderName: message.name,
      posterIconUrl: message.posterIconUrl,
      text: message.text,
      imageUrl: message.imageUrl,
      translations: message.translations,
      mine: true,
      friendState: 'self',
      friendThreadId: null,
      createdAt: message.createdAt,
    },
  });
}
