// app/api/portal/handoff/route.ts
/**
 * 共通ポータルのタイルから開かれたときの本人引き継ぎ。
 *
 * ポータルのリンクに付いた署名付きトークンを検証し、本家の本人キー
 * 解決で「ポータルの誰か」を FES の memberId に変換して、今の端末キー
 * （ブラウザ側の uid ハッシュ）を本人の memberId へ結び付ける
 * （lib/member-alias.ts）。これでブラウザで開かれても登録済みの
 * 本人として表示される。
 *
 * 今の端末キーですでにこのイベントに登録済みの場合は、登録データを
 * 隠さないよう結び付けず、そのまま返す（ok: false）。
 */
import { NextResponse } from 'next/server';
import { baseMemberIdFromRequest } from '@/lib/event-member-auth';
import { getVisitorRegistrationStatus } from '@/lib/event-register';
import { setMemberAlias } from '@/lib/member-alias';
import {
  resolvePortalMemberId,
  verifyPortalHandoffToken,
} from '@/lib/portal-handoff';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await baseMemberIdFromRequest(request);
  if ('error' in auth) return auth.error;

  const body = (await request.json().catch(() => null)) as {
    token?: unknown;
    eventId?: unknown;
  } | null;
  const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
  const verified = verifyPortalHandoffToken(body?.token);
  if (!verified || !eventId || verified.destinationId !== eventId) {
    return NextResponse.json({ ok: false, reason: 'invalid-token' });
  }

  const memberId = await resolvePortalMemberId(verified.portalMemberId);
  if (!memberId) {
    return NextResponse.json({ ok: false, reason: 'not-linked' });
  }
  if (memberId === auth.memberId) {
    return NextResponse.json({ ok: true, memberId });
  }

  const status = await getVisitorRegistrationStatus(eventId, auth.memberId);
  if (status.ok && status.registered) {
    return NextResponse.json({ ok: false, reason: 'already-registered' });
  }

  await setMemberAlias(auth.memberId, memberId, 'portal-handoff');
  return NextResponse.json({ ok: true, memberId });
}
