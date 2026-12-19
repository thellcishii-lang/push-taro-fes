// app/api/authenticator/status/route.ts
/**
 * Authenticator 連携の状態を返す
 *
 * 参照元: components/VisitorAuthenticatorLink.tsx
 * 本人確認は端末認証の ID トークン（uid）で判定する。本家と同じ方式。
 *
 * 製品単体の連携（linked / recoveryId）に加えて、共通ポータルの
 * 連携で守られているか（portalCovered / portalRecoveryId）も返す。
 * ポータルで1回連携すればポータルに入っている全製品が自動で対象に
 * なるため、画面は「連携済み（ポータル）」表示に切り替える。
 * ポータルへの問い合わせは fail-soft（失敗時は portalCovered=false）で、
 * 製品単体の連携表示を止めない。
 */
import { NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/rate-limit';
import {
  findActiveLinkByUid,
  formatRecoveryId,
  getVerifiedIdentity,
} from '@/lib/authenticator';
import {
  fetchPortalCoverage,
  isPortalCovered,
} from '@/lib/portal-authenticator-client';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const retryAfter = await enforceRateLimit(request, 'authenticator-status', 30, 60 * 1000);
  if (retryAfter !== null) {
    return NextResponse.json(
      { error: 'しばらく待ってから再度お試しください' },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  try {
    const identity = await getVerifiedIdentity(request);
    if (!identity) {
      return NextResponse.json({ error: '認証が必要です' }, { status: 401 });
    }

    const link = await findActiveLinkByUid(identity.uid);
    const coverage = await fetchPortalCoverage(identity.memberId);
    const portalCovered = isPortalCovered(coverage);
    return NextResponse.json({
      linked: !!link,
      recoveryId: link ? formatRecoveryId(link.recoveryId) : null,
      portalCovered,
      portalRecoveryId: portalCovered ? coverage?.recoveryId ?? null : null,
    });
  } catch (error: any) {
    console.error('[authenticator-status] エラー:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
