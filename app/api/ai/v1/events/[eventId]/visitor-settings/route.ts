// app/api/ai/v1/events/[eventId]/visitor-settings/route.ts
// 主催者の AI（AI編集キー）向け来場者画面設定 API。
//
// E4 では主催者の AI編集キー基盤が無かったためチャット用 AI キーで
// 認証していたが、E5 で AI編集キーが入ったためガードをそちらへ
// 寄せた（チャット用キーはここでは通らない）。
//
// - GET: イベント名・表示名（設定値と帯に出る解決値）・
//   ホーム画面アイコン URL を返す。
// - PUT: bandDisplayName と appIconUrl の変更。省略は現在値維持、
//   null・空文字は未設定に戻す（表示名はイベント名表示、アイコンは
//   既定アイコン）。アイコンの画像は POST /images でアップロードして
//   返った URL を設定する（主催者が設定画面で画像を選ぶ従来の経路も
//   そのまま使える）。変更の作法（主催者へ「表示名を変更しますか」と
//   提案し、同意を得てから変える）はガイドが担う。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { updateEvent } from '@/lib/event-store';
import {
  normalizeAppIconUrl,
  normalizeBandDisplayName,
  resolveBandDisplayName,
} from '@/lib/event';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

function settingsPayload(event: {
  name: string;
  bandDisplayName: string | null;
  appIconUrl: string | null;
}) {
  return {
    eventName: event.name,
    bandDisplayName: event.bandDisplayName,
    bandDisplayNameResolved: resolveBandDisplayName(
      event.bandDisplayName,
      event.name,
    ),
    appIconUrl: event.appIconUrl,
  };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  return NextResponse.json(settingsPayload(guard.event));
}

export async function PUT(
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
      { error: 'リクエスト形式が不正です' },
      { status: 400 },
    );
  }

  let bandDisplayName: string | null = guard.event.bandDisplayName;
  let appIconUrl: string | null = guard.event.appIconUrl;
  try {
    if (body.bandDisplayName !== undefined) {
      bandDisplayName = normalizeBandDisplayName(body.bandDisplayName);
    }
    if (body.appIconUrl !== undefined) {
      appIconUrl = normalizeAppIconUrl(body.appIconUrl);
    }
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : '入力内容の形式が不正です',
      },
      { status: 400 },
    );
  }

  const changes: string[] = [];
  if (guard.event.bandDisplayName !== bandDisplayName) {
    changes.push(
      bandDisplayName
        ? `来場者トップの表示名を「${bandDisplayName}」に変更しました`
        : '来場者トップの表示名を未設定（イベント名表示）に戻しました',
    );
  }
  if (guard.event.appIconUrl !== appIconUrl) {
    changes.push(
      appIconUrl
        ? 'ホーム画面アイコンを変更しました'
        : 'ホーム画面アイコンを既定に戻しました',
    );
  }

  if (changes.length > 0) {
    await updateEvent(eventId, { bandDisplayName, appIconUrl });
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'update',
      target: 'visitor-settings',
      summary: changes.join('／'),
    });
  }

  return NextResponse.json({
    ok: true,
    changes,
    summary:
      changes.length > 0
        ? changes.join('／')
        : '来場者画面設定に変更はありませんでした',
    ...settingsPayload({ ...guard.event, bandDisplayName, appIconUrl }),
  });
}
