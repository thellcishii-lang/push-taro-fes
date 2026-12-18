// app/api/ai/v1/me/coupons/[couponId]/route.ts
// 出店者の自分専用キー: 自社クーポン1件の変更・削除。
// 対象はキーが指す出店者本人のクーポンだけ。他社のクーポンは
// 存在自体を隠して 404 にする。
// 変更できるのはタイトル・説明・キーワードだけ。公開状態
// （active）は主催者の担当で、ここでは変えない。
// 削除は lib の deleteCoupon の鉄則どおり、来場者の取得記録が
// 残っているクーポンは 409 で断る。削除は取り消せないため確認
// カード必須: body の confirmed: true（または ?confirmed=true）が
// 無ければ実行せず、409 と対象内容を返す。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import {
  deleteCoupon,
  getCoupon,
  updateCoupon,
  type EventCoupon,
  type EventExhibitor,
} from '@/lib/event-coupon';
import { recordExhibitorAiLog } from '@/lib/exhibitor-ai-log';

export const dynamic = 'force-dynamic';

/** 自社のクーポンだけを引く。他社・不存在はどちらも 404 に倒す。 */
async function requireOwnCoupon(
  eventId: string,
  exhibitor: EventExhibitor,
  couponId: string,
): Promise<{ coupon: EventCoupon } | { error: NextResponse }> {
  const coupon = await getCoupon(eventId, couponId);
  if (!coupon || coupon.exhibitorId !== exhibitor.id) {
    return {
      error: NextResponse.json(
        {
          error:
            'そのクーポンは見つかりません。先に自社のクーポン一覧（GET /api/ai/v1/me/coupons）を取得して、idを確認してください。',
        },
        { status: 404 },
      ),
    };
  }
  return { coupon };
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ couponId: string }> },
) {
  const { couponId } = await params;
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor } = guard;

  const own = await requireOwnCoupon(eventId, exhibitor, couponId);
  if ('error' in own) return own.error;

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
          'FES のクーポンに画像はありません。title・description・keywords だけを変更できます。',
      },
      { status: 400 },
    );
  }
  if (body.active !== undefined) {
    return NextResponse.json(
      {
        error:
          '公開・非公開の切り替えは主催者の担当です。このキーでは title・description・keywords だけを変更できます。',
      },
      { status: 400 },
    );
  }
  const title = typeof body.title === 'string' ? body.title : undefined;
  if (title !== undefined && !title.trim()) {
    return NextResponse.json(
      { error: 'クーポンのタイトルが必要です' },
      { status: 400 },
    );
  }
  const input = {
    title,
    description:
      typeof body.description === 'string' ? body.description : undefined,
    keywords: Array.isArray(body.keywords)
      ? body.keywords.filter((k): k is string => typeof k === 'string')
      : undefined,
  };
  if (
    input.title === undefined &&
    input.description === undefined &&
    input.keywords === undefined
  ) {
    return NextResponse.json(
      { error: '変更項目がありません' },
      { status: 400 },
    );
  }

  try {
    const coupon = await updateCoupon(eventId, couponId, input);
    if (!coupon) {
      return NextResponse.json(
        { error: 'そのクーポンは見つかりません。' },
        { status: 404 },
      );
    }
    const summary = `自分のクーポンを変更しました（「${coupon.title}」・${coupon.active ? '公開中' : '非公開'}）`;
    await recordExhibitorAiLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      exhibitorId: exhibitor.id,
      action: 'update',
      target: `coupons/${couponId}`,
      summary,
    });
    return NextResponse.json({ coupon, summary });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'クーポンの変更に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ couponId: string }> },
) {
  const { couponId } = await params;
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor } = guard;

  const own = await requireOwnCoupon(eventId, exhibitor, couponId);
  if ('error' in own) return own.error;

  // 削除は取り消せないため、出店者の確認（confirmed: true）が
  // 無ければ実行しない。body の JSON とクエリの両方を受け付ける。
  let confirmed = new URL(request.url).searchParams.get('confirmed') === 'true';
  if (!confirmed) {
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') {
        confirmed =
          (parsed as Record<string, unknown>).confirmed === true;
      }
    } catch {
      // body 無しは未確認として扱う
    }
  }
  if (!confirmed) {
    return NextResponse.json(
      {
        error:
          'クーポンの削除は取り消せません。削除するクーポンの内容を出店者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        coupon: own.coupon,
      },
      { status: 409 },
    );
  }

  try {
    const result = await deleteCoupon(eventId, couponId);
    if (!result.ok && result.reason === 'not-found') {
      return NextResponse.json(
        { error: 'そのクーポンは見つかりません。' },
        { status: 404 },
      );
    }
    if (!result.ok) {
      // 取得記録が残っているクーポンは履歴保護のため削除できない。
      // 公開・非公開の切り替えは主催者の担当なので、非公開化は
      // 主催者への依頼を案内する。
      return NextResponse.json(
        {
          error: `このクーポンには来場者の取得記録が残っているため削除できません（取得${result.claimedCount}件・消込済み${result.redeemedCount}件）。来場者への表示を止める場合は、主催者に連絡して非公開にしてもらってください。`,
          coupon: result.coupon,
        },
        { status: 409 },
      );
    }
    const summary = `自分のクーポンを削除しました（「${result.coupon.title}」）`;
    await recordExhibitorAiLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      exhibitorId: exhibitor.id,
      action: 'delete',
      target: `coupons/${couponId}`,
      summary,
    });
    return NextResponse.json({ deleted: true, coupon: result.coupon, summary });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'クーポンの削除に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }
}
