// app/api/events/[eventId]/notifications/off/route.ts
// 本人がプッシュ通知をオフにする。全トークンを言語別・チャンネル別の
// FCM トピックから外し、オフ状態をアプリ内ポータルのミュートに記録する
// （自動付け直しで戻らないため）。再度オンにする場合は、登録バナーの
// 明示的な有効化で戻る。
import { NextResponse } from 'next/server';
import { disableEventPush } from '@/lib/event-register';
import { memberIdFromRequest } from '@/lib/event-member-auth';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;

  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const result = await disableEventPush(eventId, auth.memberId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, pushEnabled: false });
}
