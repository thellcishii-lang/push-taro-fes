// app/api/ai/guide/route.ts
// 出店者の自分専用AIキー向け接続ガイドの配信。
// 接続メッセージ（lib/exhibitor-ai-guide.ts）がこの URL を指し、
// 出店者の AI が最初に読む。内容は公開情報（キー自体は含まない）。
import { buildExhibitorAiGuide } from '@/lib/exhibitor-ai-guide';
import { resolveAppOrigin } from '@/lib/app-origin';

export const dynamic = 'force-dynamic';

export async function GET() {
  const origin = resolveAppOrigin();
  return new Response(buildExhibitorAiGuide(origin), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
