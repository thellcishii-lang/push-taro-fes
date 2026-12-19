// app/api/authenticator/recover/route.ts
/**
 * 機種変更・端末故障時の引き継ぎ（復旧ID＋6桁コード）
 *
 * 参照元: components/VisitorAuthenticatorLink.tsx
 *
 * 流れ:
 *   1. 新端末の ID トークン（端末認証の uid / memberId）を本人キーとして受ける
 *   2. まず製品単体の連携ドキュメントを引き、コードを検証する
 *      （試行制限・リプレイ防止は lib/authenticator 側）
 *   3. 製品単体の連携が無い（not_found）場合だけ、共通ポータルの
 *      連携として本家へ検証を問い合わせる。ポータルで1回連携すれば
 *      全製品が対象になるため、ポータルの復旧IDでも引き継げる。
 *   4. 旧端末の本人データを新端末へ付け替え（移動。旧側は削除）。
 *      製品単体の連携では連携ドキュメントの所有者も新端末へ移し、
 *      ポータル連携では本家側の紐付けが新端末へ移る（製品側に
 *      連携ドキュメントは作らない）。
 * エラーメッセージは「復旧IDが無いのか、コードが違うのか」を
 * 区別しない形にそろえる（総当たりへの情報漏れを避ける）。本家と同じ方式。
 * 製品単体の連携ドキュメントが存在するのにコードが違う場合（invalid /
 * replay / locked）はポータルへ問い合わせない（試行の二重計上と
 * 情報漏れを避けるため。ポータル経路は製品単体に無い復旧IDだけ）。
 */
import { NextResponse } from 'next/server';
import { enforceRateLimit } from '@/lib/rate-limit';
import {
  findActiveLinkByUid,
  getVerifiedIdentity,
  normalizeRecoveryId,
  retargetLink,
  transferMemberData,
  verifyRecoveryCode,
} from '@/lib/authenticator';
import { isValidRecoveryId } from '@/lib/totp';
import { memberIdForDevice } from '@/lib/event-coupon';
import { verifyPortalRecovery } from '@/lib/portal-authenticator-client';

export const dynamic = 'force-dynamic';

const GENERIC_ERROR = '復旧IDまたはコードが正しくありません';
const LOCKED_ERROR = '試行回数が上限に達しました。しばらく待ってから再度お試しください';

export async function POST(request: Request) {
  const retryAfter = await enforceRateLimit(request, 'authenticator-recover', 10, 60 * 1000);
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

    const body = await request.json().catch(() => ({}));
    const recoveryIdInput = typeof body?.recoveryId === 'string' ? body.recoveryId : '';
    const code = typeof body?.code === 'string' ? body.code : '';

    if (!isValidRecoveryId(recoveryIdInput) || !/^\d{6}$/.test(code.replace(/\s/g, ''))) {
      return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
    }
    const recoveryId = normalizeRecoveryId(recoveryIdInput);

    // この端末に別の連携が既に有効なら、引き継ぎで混ざるのを避けて止める
    // （ポータル経路でも同じ。製品単体の連携を持つ端末へ別の引き継ぎを
    // 重ねないため）
    const ownActive = await findActiveLinkByUid(identity.uid);
    if (ownActive && ownActive.recoveryId !== recoveryId) {
      return NextResponse.json(
        { error: 'この端末は既に別の連携が有効になっています' },
        { status: 400 },
      );
    }

    const { result, link } = await verifyRecoveryCode(recoveryId, code);
    if (!result.ok || !link) {
      if (!result.ok && result.reason === 'locked') {
        return NextResponse.json({ error: LOCKED_ERROR }, { status: 429 });
      }
      if (!result.ok && result.reason === 'not_found') {
        // 製品単体に無い復旧IDは、共通ポータルの連携として検証する
        return recoverViaPortal(recoveryId, code, identity);
      }
      return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
    }

    // 同じ端末での確認だった場合は付け替え不要
    if (link.customerUid === identity.uid) {
      return NextResponse.json({ alreadyCurrent: true, eventCount: 0, viaPortal: false });
    }

    // 旧端末の本人キー: 確定時に記録した補助キーを優先し、欠けていれば
    // 旧端末の uid から再導出する（memberId は uid の決定的なハッシュ）。
    const oldMemberId = link.memberId || memberIdForDevice(link.customerUid);
    const { transferredEventIds } = await transferMemberData(
      { uid: link.customerUid, memberId: oldMemberId },
      identity,
    );
    await retargetLink(link, identity);

    return NextResponse.json({
      alreadyCurrent: false,
      eventCount: transferredEventIds.length,
      viaPortal: false,
    });
  } catch (error: any) {
    console.error('[authenticator-recover] エラー:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * 共通ポータルの連携による引き継ぎ。
 * 本家が検証に成功すると、その製品に紐付いていた旧本人キー（memberId）が
 * 返る。旧本人キーのデータを新端末へ付け替え、本家側の紐付けは本家が
 * 新本人キーへ移す（verify-recovery の newIdentityKey）。
 * 旧本人キーが無い（この製品がポータルへ未紐付け）場合は引き継ぐ
 * データが無いため、汎用エラーとする（連携自体は本家側で新端末へ
 * 付き直るため、以降はポータル連携の対象になる）。
 */
async function recoverViaPortal(
  recoveryId: string,
  code: string,
  identity: { uid: string; memberId: string },
) {
  const portal = await verifyPortalRecovery(recoveryId, code, identity.memberId);
  if (!portal.ok) {
    if (portal.reason === 'locked') {
      return NextResponse.json({ error: LOCKED_ERROR }, { status: 429 });
    }
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  if (!portal.identityKey) {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  // 既にこの端末の本人キーが紐付いている場合は付け替え不要
  if (portal.identityKey === identity.memberId) {
    return NextResponse.json({ alreadyCurrent: true, eventCount: 0, viaPortal: true });
  }

  // 旧端末の uid は本家から返らない（本人キーのみ）。付け替えは
  // memberId だけで完結するため uid は空で渡す。FES の日次リセットで
  // 既に消えたデータは移動対象が無いだけで、製品単体の引き継ぎと
  // 同じ扱いになる（存在するデータだけを移し、消えた分は蘇らせない）。
  const { transferredEventIds } = await transferMemberData(
    { uid: '', memberId: portal.identityKey },
    identity,
  );

  return NextResponse.json({
    alreadyCurrent: false,
    eventCount: transferredEventIds.length,
    viaPortal: true,
  });
}
