// app/api/portal/chat/[threadId]/route.ts
// イベント終了後に保持された問い合わせチャットの読み取り専用表示。
// 本人のスレッドだけを返し、開いた時点で本人の未読を消す。
// イベントは終わっているため返信はできない（発言は残すだけ）。
import { NextResponse } from 'next/server';
import { resolvePortalMember } from '@/lib/portal';
import { resolveChatIdentity } from '@/lib/member-chat';
import {
  getPortalChatThread,
  listPortalChatMessages,
  markPortalChatThreadRead,
} from '@/lib/portal-chat-archive';

export const dynamic = 'force-dynamic';

const MESSAGE_LIMIT = 200;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ threadId: string }> },
) {
  const { threadId } = await params;
  const auth = await resolvePortalMember(request);
  if (!auth) {
    return NextResponse.json({ error: '認証が必要です' }, { status: 401 });
  }
  const identity = resolveChatIdentity(auth.memberId);
  const thread = await getPortalChatThread(threadId);
  if (!thread || !identity || thread.memberId !== identity.identityKey) {
    return NextResponse.json(
      { error: 'チャットが見つかりません' },
      { status: 404 },
    );
  }
  const messages = await listPortalChatMessages(threadId, MESSAGE_LIMIT);
  if (thread.unreadForMember > 0) {
    await markPortalChatThreadRead(threadId);
  }
  return NextResponse.json({
    thread: {
      id: thread.id,
      pairType: thread.pairType,
      exhibitorName: thread.exhibitorName,
      eventName: thread.eventName,
      archivedAt: thread.archivedAt,
    },
    messages,
  });
}
