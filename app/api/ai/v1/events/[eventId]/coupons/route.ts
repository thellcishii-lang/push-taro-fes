// app/api/ai/v1/events/[eventId]/coupons/route.ts
// AI編集: クーポンの取得・作成（初詣ベース移植 E5）。
// 作成は管理画面の API と同じ createCoupon を通す（出店者の確認・
// 件数上限・翻訳はそちら側）。EVENT にはクーポン投稿設定
// （承認制・発行手数料）が無く、作ったその場で来場者に公開される。
// そのため作成は「発行」の操作として確認カード必須: body の
// confirmed: true が無ければ実行せず、409 と内容を返す（E3 の
// 自分専用キーと同じ作法）。
// 掲載停止中（billingSuspended）の出店者のクーポンは来場者に
// 表示されない。作成自体は止めないが、戻り値の summary で伝える。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import {
  createCoupon,
  getExhibitor,
  listCoupons,
} from '@/lib/event-coupon';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const coupons = await listCoupons(eventId);
  return NextResponse.json({ coupons });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;

  if (guard.event.finalizedAt) {
    return NextResponse.json(
      { error: '終了処理済みのイベントは変更できません' },
      { status: 409 },
    );
  }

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
          'FES のクーポンに画像はありません。title・description・keywords だけを指定できます。',
      },
      { status: 400 },
    );
  }
  const exhibitorId =
    typeof body.exhibitorId === 'string' ? body.exhibitorId : '';
  const title = typeof body.title === 'string' ? body.title : '';
  if (!exhibitorId || !title.trim()) {
    return NextResponse.json(
      {
        error:
          'exhibitorId と title が必要です。exhibitorId はイベントの現状まとめ（GET /api/ai/v1/events/{eventId}）の exhibitors から選んでください。',
      },
      { status: 400 },
    );
  }
  const description =
    typeof body.description === 'string' ? body.description : undefined;
  const keywords = Array.isArray(body.keywords)
    ? body.keywords.filter((k): k is string => typeof k === 'string')
    : undefined;

  const exhibitor = await getExhibitor(eventId, exhibitorId);
  if (!exhibitor) {
    return NextResponse.json(
      { error: '出店者が見つかりません' },
      { status: 404 },
    );
  }

  if (body.confirmed !== true) {
    const summary = `クーポンを作成します（${exhibitor.name}：「${title.trim()}」・作成と同時に公開）`;
    return NextResponse.json(
      {
        error:
          'FES のクーポンは作成したその場で来場者に公開されます。内容（出店者・タイトル・説明）を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingCoupon: {
          exhibitorId,
          exhibitorName: exhibitor.name,
          title,
          description: description ?? '',
          keywords: keywords ?? [],
        },
        summary,
      },
      { status: 409 },
    );
  }

  try {
    const coupon = await createCoupon(eventId, {
      exhibitorId,
      title,
      description,
      keywords,
    });
    const summary = exhibitor.billingSuspended
      ? `クーポンを作成しました（${coupon.exhibitorName}：「${coupon.title}」）。ただしこの出店者は現在掲載停止中のため、来場者には表示されていません。`
      : `クーポンを作成しました（${coupon.exhibitorName}：「${coupon.title}」・公開中）`;
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'create',
      target: 'coupons',
      summary,
    });
    return NextResponse.json({ coupon, summary }, { status: 201 });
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
}
