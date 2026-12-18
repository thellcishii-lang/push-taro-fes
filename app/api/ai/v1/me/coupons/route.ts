// app/api/ai/v1/me/coupons/route.ts
// 出店者の自分専用キー: 自社クーポンの取得・作成。
// 扱えるのはキーが指す出店者本人のクーポンだけ（他社のクーポンは
// 一覧に出さないし、作成時の exhibitorId はキーから決まる）。
// 作成の判定は既存の createCoupon（lib/event-coupon.ts）が正本:
// タイトル必須、イベント全体の上限（couponCap）、作成時に自動翻訳。
// FES にはクーポン投稿設定（承認制・発行手数料）が無く、作った
// その場で来場者に公開される。そのため作成は「発行」の操作として
// 確認カード必須: body の confirmed: true が無ければ実行せず、
// 409 と内容を返す（AI は内容を出店者に提示して確認を取り、
// confirmed: true で再送する。初詣の有料発行と同じ作法）。
// 掲載停止中（billingSuspended）の出店者のクーポンは来場者に
// 表示されない。作成自体は主催者の登録と同じく止めないが、
// 戻り値の summary でその状態を伝える。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import {
  countClaimsByExhibitor,
  createCoupon,
  listCoupons,
} from '@/lib/event-coupon';
import { MAX_COUPONS_PER_EVENT } from '@/lib/event';
import { recordExhibitorAiLog } from '@/lib/exhibitor-ai-log';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor, event } = guard;
  const [allCoupons, counts] = await Promise.all([
    listCoupons(eventId),
    countClaimsByExhibitor(eventId, exhibitor.id),
  ]);
  // 自社のクーポンだけを返す（取得・消込件数つき。出店者画面と同じ）。
  const coupons = allCoupons
    .filter((coupon) => coupon.exhibitorId === exhibitor.id)
    .map((coupon) => ({
      ...coupon,
      claimedCount: counts.get(coupon.id)?.claimedCount ?? 0,
      redeemedCount: counts.get(coupon.id)?.redeemedCount ?? 0,
    }));
  return NextResponse.json({
    coupons,
    // 作成の出し分け・説明用: イベント全体の上限と現在件数、自社の
    // 掲載停止状態。
    couponCap: event.couponCap ?? MAX_COUPONS_PER_EVENT,
    totalCouponCount: allCoupons.length,
    billingSuspended: exhibitor.billingSuspended,
  });
}

export async function POST(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor } = guard;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  if (body.imageUrl !== undefined) {
    return NextResponse.json(
      {
        error:
          'FES のクーポンに画像はありません。title・description・keywords だけを指定できます。',
      },
      { status: 400 },
    );
  }
  const title = typeof body.title === 'string' ? body.title : '';
  if (!title.trim()) {
    return NextResponse.json(
      { error: 'クーポンのタイトルが必要です' },
      { status: 400 },
    );
  }
  const description =
    typeof body.description === 'string' ? body.description : undefined;
  const keywords = Array.isArray(body.keywords)
    ? body.keywords.filter((k): k is string => typeof k === 'string')
    : undefined;

  // FES のクーポンは作成したその場で来場者に公開される。発行は
  // 取り消しにくい操作のため、出店者の確認（confirmed: true）が
  // 無ければ実行しない。内容を返し、AI が出店者に提示して確認を
  // 取ってから再送する。
  if (body.confirmed !== true) {
    return NextResponse.json(
      {
        error:
          'FES のクーポンは作成したその場で来場者に公開されます。内容（タイトル・説明）を出店者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        coupon: { title, description: description ?? '', keywords: keywords ?? [] },
      },
      { status: 409 },
    );
  }

  let coupon;
  try {
    coupon = await createCoupon(eventId, {
      exhibitorId: exhibitor.id,
      title,
      description,
      keywords,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'クーポンの作成に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }

  const summary = exhibitor.billingSuspended
    ? `自分のクーポンを作成しました（「${coupon.title}」）。ただし現在は掲載停止中のため、来場者には表示されていません。主催者へご連絡ください。`
    : `自分のクーポンを作成しました（「${coupon.title}」・公開中）`;
  await recordExhibitorAiLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    exhibitorId: exhibitor.id,
    action: 'create',
    target: 'coupons',
    summary,
  });
  return NextResponse.json({ coupon, summary }, { status: 201 });
}
