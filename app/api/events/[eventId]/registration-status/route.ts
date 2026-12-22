// app/api/events/[eventId]/registration-status/route.ts
// 来場者本人の登録状態の確認。来場者ページが開くたびに呼び、登録済みの
// 端末には登録バナー（プッシュ通知を受け取る）を出さないために使う。
// 認証は他の来場者 API と同じ作法: 端末認証のトークンから memberId を導く。
import { NextResponse } from 'next/server';
import { memberIdFromRequest } from '@/lib/event-member-auth';
import { getVisitorRegistrationStatus } from '@/lib/event-register';
import { syncUnifiedPortalTile } from '@/lib/portal-link';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;

  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const result = await getVisitorRegistrationStatus(eventId, auth.memberId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  // 登録済みの来場者がイベントトップを開いたタイミングで、共通ポータルの
  // バッジ数を最新に合わせる（数が変わったときだけ送り直される。
  // 失敗しても状態確認自体は成立させる）。
  if (result.registered) {
    try {
      await syncUnifiedPortalTile(eventId, auth.memberId);
    } catch (error) {
      console.warn('[portal-link] 共通ポータルのバッジ同期に失敗:', error);
    }
  }

  // pushEnabled は、本人の実際の購読（トークン）の有無。画面は現在の
  // 開き方ではなくこちらで「通知が有効か」を表示する。channels は
  // 現在のチャンネル選択（端末側の保持と突き合わせて復元に使う）。
  // memberId は画面が「マイポータルに戻る」のキー付き入口に使う。
  // memberIdFromRequest で別名解決済みで、タイル同期の identityKey と
  // 同じキー。素の /portal へ戻すと別会員を作り得るためキー付きで通す。
  return NextResponse.json({
    registered: result.registered,
    pushEnabled: result.pushEnabled,
    channels: result.channels,
    memberId: auth.memberId,
  });
}
