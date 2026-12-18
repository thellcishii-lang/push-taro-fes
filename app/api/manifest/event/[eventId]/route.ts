// app/api/manifest/event/[eventId]/route.ts
/**
 * 来場者ページ専用の Web App Manifest。
 *
 * iPhone で「ホーム画面に追加」したときに Safari のブックマークでは
 * なく Web アプリ（スタンドアローン）として開かれるために必要。
 * start_url / scope をそのイベントの来場者ページに絞り、名前には
 * イベント名を使う（複数のイベントを追加しても見分けられる）。
 * アイコンは主催者が設定した画像（event.appIconUrl）があれば
 * それを指す。組み立ては lib/event-manifest.ts。
 */

import { eventManifestResponse } from '@/lib/event-manifest';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { eventId } = await params;
  return eventManifestResponse(eventId);
}
