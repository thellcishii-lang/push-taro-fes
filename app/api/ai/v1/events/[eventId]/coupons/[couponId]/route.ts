// app/api/ai/v1/events/[eventId]/coupons/[couponId]/route.ts
// AI編集: クーポン1件の編集・公開/非公開の切り替え・削除
// （初詣ベース移植 E5）。
// 保存は lib/event-coupon.ts の updateCoupon を通す（翻訳の作り直しは
// そちら側）。公開状態（active）の切り替えは主催者の担当で、この
// ルートが担う（出店者の自分専用キーでは変えられない）。
// - 非公開から公開への切り替え（active: true）は、来場者に公開される
//   操作のため主催者の確認（confirmed: true）が必須（409＋要約）。
// - 非公開化（active: false）と内容だけの変更は確認なしでできる。
// - 削除は確認必須。来場者の取得記録があるクーポンは削除できない
//   （409。その場合は非公開化で対応する）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { deleteCoupon, getCoupon, updateCoupon } from '@/lib/event-coupon';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function notFound() {
  return NextResponse.json(
    {
      error:
        'そのクーポンは見つかりません。先にクーポン一覧を取得して、idを確認してください。',
    },
    { status: 404 },
  );
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ eventId: string; couponId: string }> },
) {
  const { eventId, couponId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  const existing = await getCoupon(eventId, couponId);
  if (!existing) return notFound();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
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
          'FES のクーポンに画像はありません。title・description・keywords・active だけを変更できます。',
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
    active: typeof body.active === 'boolean' ? body.active : undefined,
  };
  if (
    input.title === undefined &&
    input.description === undefined &&
    input.keywords === undefined &&
    input.active === undefined
  ) {
    return NextResponse.json(
      { error: '変更項目がありません' },
      { status: 400 },
    );
  }

  // 非公開から公開への切り替えは主催者の確認が必須
  const publishing = input.active === true && !existing.active;
  if (publishing && body.confirmed !== true) {
    const summary = `クーポンを公開します（${existing.exhibitorName}：「${input.title ?? existing.title}」）`;
    return NextResponse.json(
      {
        error:
          'クーポンの公開は主催者の確認が必要です。内容を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingCoupon: { ...existing, ...input },
        summary,
      },
      { status: 409 },
    );
  }

  try {
    const coupon = await updateCoupon(eventId, couponId, input);
    if (!coupon) return notFound();
    const summary = `クーポンを変更しました（${coupon.exhibitorName}：「${coupon.title}」・${coupon.active ? '公開中' : '非公開'}）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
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
  { params }: { params: Promise<{ eventId: string; couponId: string }> },
) {
  const { eventId, couponId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

  const existing = await getCoupon(eventId, couponId);
  if (!existing) return notFound();

  let confirmed = new URL(request.url).searchParams.get('confirmed') === 'true';
  if (!confirmed) {
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') {
        confirmed = (parsed as Record<string, unknown>).confirmed === true;
      }
    } catch {
      // body 無しは未確認として扱う
    }
  }
  if (!confirmed) {
    const summary = `クーポンを削除します（${existing.exhibitorName}：「${existing.title}」）`;
    return NextResponse.json(
      {
        error:
          'クーポンの削除は取り消せません。削除するクーポンの内容を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingCoupon: existing,
        summary,
      },
      { status: 409 },
    );
  }

  const result = await deleteCoupon(eventId, couponId);
  if (!result.ok) {
    if (result.reason === 'not-found') return notFound();
    return NextResponse.json(
      {
        error: `来場者が取得済みのクーポン（取得 ${result.claimedCount} 件）は削除できません。削除の代わりに PUT で active: false にして非公開にしてください。`,
        claimedCount: result.claimedCount,
        redeemedCount: result.redeemedCount,
      },
      { status: 409 },
    );
  }

  const summary = `クーポンを削除しました（${result.coupon.exhibitorName}：「${result.coupon.title}」）`;
  await recordAiEditLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    action: 'delete',
    target: `coupons/${couponId}`,
    summary,
  });
  return NextResponse.json({ ok: true, coupon: result.coupon, summary });
}
