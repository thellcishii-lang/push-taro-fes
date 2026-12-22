// app/api/portal/add/route.ts
/**
 * 「マイポータルに追加」の状態取得と実行（来場者画面の1タップ追加）。
 *
 * - GET  ?eventId=… … 追加済みかどうかをサーバーの控え
 *   （portalAddedAt / portalBadgeSnapshot）で返す。画面表示の正は
 *   ここで、端末側の保存では判定しない。
 * - POST { eventId } … 参加先タイルを本家（push-taro.com）へ送って
 *   追加し、遷移先のポータル入口 URL（本人キー＝別名解決済み
 *   memberId 付き、追加完了の確認表示つき）を返す。画面はその URL へ
 *   遷移するだけ。本家側では既存の共通会員へ紐付ける／無ければ作る
 *   （重複ポータルは入口で統合される）。
 *
 * 本人確認は他の来場者 API と同じく端末認証の ID トークン。
 * memberId は別名解決済み（タイル同期・ポータル入口と同じキー）。
 */
import { NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/rate-limit';
import { memberIdFromRequest } from '@/lib/event-member-auth';
import { getEvent } from '@/lib/event-store';
import {
  addParticipationToPortal,
  getPortalAddedState,
} from '@/lib/portal-link';
import { buildUnifiedPortalSessionUrl } from '@/lib/portal-link-shared';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const retryAfter = await enforceRateLimit(request, 'portal-add', 30, 60 * 1000);
  if (retryAfter !== null) {
    return NextResponse.json(
      { error: 'しばらく待ってから再度お試しください' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }
  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const eventId = new URL(request.url).searchParams.get('eventId') ?? '';
  if (!eventId) {
    return NextResponse.json(
      { error: 'イベントの指定が正しくありません' },
      { status: 400 },
    );
  }
  const state = await getPortalAddedState(eventId, auth.memberId);
  return NextResponse.json({
    registered: state.registered,
    added: state.added,
    memberId: auth.memberId,
  });
}

export async function POST(request: Request) {
  const retryAfter = await enforceRateLimit(request, 'portal-add', 30, 60 * 1000);
  if (retryAfter !== null) {
    return NextResponse.json(
      { error: 'しばらく待ってから再度お試しください' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }
  const auth = await memberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const body = (await request.json().catch(() => ({}))) as {
    eventId?: unknown;
  };
  const eventId = typeof body.eventId === 'string' ? body.eventId : '';
  if (!eventId) {
    return NextResponse.json(
      { error: 'イベントの指定が正しくありません' },
      { status: 400 },
    );
  }
  const event = await getEvent(eventId);
  if (!event) {
    return NextResponse.json(
      { error: 'イベントが見つかりません' },
      { status: 404 },
    );
  }

  const result = await addParticipationToPortal(eventId, auth.memberId);
  if (result === 'not-registered') {
    return NextResponse.json(
      { error: 'このイベントに登録してから追加できます' },
      { status: 403 },
    );
  }
  if (result === 'failed') {
    // シークレット未設定・本家への送信失敗。追加できていないので
    // ポータルへは遷移させず、画面に失敗を出す。
    return NextResponse.json(
      { error: 'マイポータルへ追加できませんでした' },
      { status: 502 },
    );
  }
  return NextResponse.json({
    added: true,
    alreadyAdded: result === 'already-added',
    memberId: auth.memberId,
    portalUrl: buildUnifiedPortalSessionUrl(auth.memberId, {
      addedDestinationId: eventId,
    }),
  });
}
