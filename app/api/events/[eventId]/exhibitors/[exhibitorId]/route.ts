// app/api/events/[eventId]/exhibitors/[exhibitorId]/route.ts
// 主催者向け: 出店者情報の編集（PATCH）と削除（DELETE）。
// 編集は名前とメールアドレスだけ（パスワードには触れない）。
// 削除は、クーポンや取得・消込の履歴がある出店者を拒否する
// （lib/exhibitor-access.ts の deleteExhibitor が判定し、409 で理由を返す）。
import { NextResponse } from 'next/server';
import { requireEventOwner } from '@/lib/event-auth';
import {
  ExhibitorAccessError,
  deleteExhibitor,
  updateExhibitorProfile,
} from '@/lib/exhibitor-access';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'リクエスト形式が不正です' }, { status: 400 });
  }
  const name = typeof body.name === 'string' ? body.name : '';
  const email = typeof body.email === 'string' ? body.email : null;

  try {
    const result = await updateExhibitorProfile({
      eventId,
      exhibitorId,
      name,
      email,
    });
    return NextResponse.json({
      ok: true,
      exhibitor: { id: result.id, name: result.name, email: result.email },
    });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: '出店者情報の更新に失敗しました' },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ eventId: string; exhibitorId: string }> },
) {
  const { eventId, exhibitorId } = await params;
  const guard = await requireEventOwner(request, eventId);
  if ('error' in guard) return guard.error;

  try {
    await deleteExhibitor({ eventId, exhibitorId });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ExhibitorAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      { error: '出店者の削除に失敗しました' },
      { status: 500 },
    );
  }
}
