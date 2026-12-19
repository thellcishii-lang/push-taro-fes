// app/api/ai/v1/events/[eventId]/visitor-settings/guide/route.ts
// 来場者画面設定の AI 向け接続ガイドの配信。
// 主催者が AI にこの URL と AI キーを渡すと、AI が最初に読む。
// 内容は公開情報（キー自体は含まない）。出店者ガイド
// （/api/ai/guide）と同じ作法で認証なしに返す。
import { buildVisitorSettingsAiGuide } from '@/lib/visitor-settings-ai-guide';
import { resolveAppOrigin } from '@/lib/app-origin';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const origin = resolveAppOrigin();
  return new Response(buildVisitorSettingsAiGuide(origin, eventId), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
