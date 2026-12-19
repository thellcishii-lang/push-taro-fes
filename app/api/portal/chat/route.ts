// app/api/portal/chat/route.ts
// ポータルのチャット集約: 本人のチャットを1か所に束ねて返す。
// - お客さん同士のチャット（イベントの外にあるスレッド）
// - イベント終了後に保持された問い合わせチャット（読み取り専用）
// イベント開催中の問い合わせは各イベントの画面で扱う（ここには
// 出さない。ポータルはイベントをまたぐ会話と、終了後も残る会話の
// 置き場所）。
import { NextResponse } from 'next/server';
import { resolvePortalMember } from '@/lib/portal';
import { resolveChatIdentity } from '@/lib/member-chat';
import { listMemberChatThreadsForMember } from '@/lib/member-chat-store';
import { buildMemberChatThreadView } from '@/lib/member-chat-view';
import { listBlockedOtherMemberIds } from '@/lib/member-friend-store';
import { listPortalChatThreadsForMember } from '@/lib/portal-chat-archive';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await resolvePortalMember(request);
  if (!auth) {
    return NextResponse.json({ error: '認証が必要です' }, { status: 401 });
  }
  const identity = resolveChatIdentity(auth.memberId);
  if (!identity) {
    return NextResponse.json({ memberThreads: [], archivedThreads: [] });
  }

  const [memberThreads, archivedThreads] = await Promise.all([
    (async () => {
      // ブロック関係の相手との会話はポータルの一覧にも出さない
      const blockedOthers = await listBlockedOtherMemberIds(
        identity.identityKey,
      );
      return (
        await Promise.all(
          (
            await listMemberChatThreadsForMember(identity.identityKey)
          ).map((thread) =>
            buildMemberChatThreadView(thread, identity.identityKey),
          ),
        )
      ).filter(
        (view) => view !== null && !blockedOthers.has(view.otherMemberId),
      );
    })(),
    listPortalChatThreadsForMember(identity.identityKey),
  ]);

  return NextResponse.json({
    memberThreads,
    archivedThreads: archivedThreads.map((thread) => ({
      id: thread.id,
      pairType: thread.pairType,
      exhibitorName: thread.exhibitorName,
      eventName: thread.eventName,
      lastMessageText: thread.lastMessageText,
      lastMessageAt: thread.lastMessageAt,
      unread: thread.unreadForMember,
    })),
  });
}
