// app/api/ai/v1/me/route.ts
// 出店者の自分専用キー: キーだけで自分の所属を返す発見入口。
// キーが指す本人（イベント・会社名）と、そのキーでできることの
// 範囲だけを返す。他社やイベント設定は一切出さない。
// FES には広告主（協賛）の役が無いため、出店者専用。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { exhibitor, event } = guard;
  return NextResponse.json({
    event: { id: guard.eventId, name: event.name },
    exhibitor: {
      id: exhibitor.id,
      name: exhibitor.name,
    },
    // このキーでできること（自分のレコードだけ）。
    scope: ['profile', 'coupons', 'images'],
  });
}
