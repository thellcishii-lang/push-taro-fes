// app/api/events/[eventId]/exhibitor-me/route.ts
// 出店者画面用: 出店者セッション（カスタムトークン）の所属出店者を返す。
// PATCH は出店者本人の表示言語とチャット用プロフィール（ひとこと・
// アイコン）の変更。渡された項目だけを書き換える。
// 認可はトークンのクレーム（eventId / exhibitorId）が正本で、ドキュメントの
// 存在も確認する。旧方式の Auth アカウント（authUid）照合は廃止した。
import { NextResponse } from 'next/server';
import { getRequestAuth } from '@/lib/event-auth';
import {
  getExhibitor,
  updateExhibitorChatProfile,
  updateExhibitorLanguage,
  updateExhibitorLpPage,
} from '@/lib/event-coupon';
import { LpGateError, resolveLpPatch } from '@/lib/event-lp-page';
import { validateShopChatComment } from '@/lib/event-chat-settings';
import type { EventExhibitor } from '@/lib/event-coupon';
import { isLocale } from '@/lib/i18n';

export const dynamic = 'force-dynamic';

async function sessionExhibitor(
  request: Request,
  eventId: string,
): Promise<{ exhibitor: EventExhibitor } | { error: NextResponse }> {
  const auth = await getRequestAuth(request);
  if (!auth) {
    return {
      error: NextResponse.json({ error: '認証が必要です' }, { status: 401 }),
    };
  }
  if (!auth.exhibitor || auth.exhibitor.eventId !== eventId) {
    return {
      error: NextResponse.json(
        { error: 'このイベントの出店者として登録されていません' },
        { status: 403 },
      ),
    };
  }
  const exhibitor = await getExhibitor(eventId, auth.exhibitor.exhibitorId);
  if (!exhibitor) {
    return {
      error: NextResponse.json(
        { error: 'このイベントの出店者として登録されていません' },
        { status: 403 },
      ),
    };
  }
  return { exhibitor };
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const session = await sessionExhibitor(request, eventId);
  if ('error' in session) return session.error;
  return NextResponse.json({ exhibitor: session.exhibitor });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const session = await sessionExhibitor(request, eventId);
  if ('error' in session) return session.error;
  const { exhibitor } = session;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'リクエスト形式が不正です' }, { status: 400 });
  }
  const updated = { ...exhibitor };
  if (body.lang !== undefined) {
    if (!isLocale(body.lang)) {
      return NextResponse.json(
        { error: '対応していない言語です' },
        { status: 400 },
      );
    }
    await updateExhibitorLanguage(eventId, exhibitor.id, body.lang);
    updated.lang = body.lang;
  }
  if (body.chatComment !== undefined || body.chatIconUrl !== undefined) {
    let chatComment: string | undefined;
    if (body.chatComment !== undefined) {
      try {
        chatComment = validateShopChatComment(body.chatComment);
      } catch (error) {
        return NextResponse.json(
          {
            error:
              error instanceof Error
                ? error.message
                : 'ひとことの形式が不正です',
          },
          { status: 400 },
        );
      }
    }
    const chatIconUrl =
      body.chatIconUrl === undefined
        ? undefined
        : typeof body.chatIconUrl === 'string' &&
            body.chatIconUrl.startsWith('https://') &&
            body.chatIconUrl.length <= 2048
          ? body.chatIconUrl
          : null;
    await updateExhibitorChatProfile(eventId, exhibitor.id, {
      chatComment,
      chatIconUrl,
    });
    if (chatComment !== undefined) updated.chatComment = chatComment;
    if (chatIconUrl !== undefined) updated.chatIconUrl = chatIconUrl;
  }
  if (
    body.imageUrl !== undefined ||
    body.lpPage !== undefined ||
    body.pageStyle !== undefined
  ) {
    try {
      const lpPatch = resolveLpPatch(body, exhibitor.lpPage);
      await updateExhibitorLpPage(eventId, exhibitor.id, lpPatch);
      if (lpPatch.imageUrl !== undefined) updated.imageUrl = lpPatch.imageUrl;
      if (lpPatch.lpPage !== undefined) updated.lpPage = lpPatch.lpPage;
      if (lpPatch.pageStyle !== undefined) {
        updated.pageStyle = lpPatch.pageStyle;
      }
    } catch (error) {
      if (error instanceof LpGateError) {
        return NextResponse.json(
          { error: error.message, lpMissing: error.lpMissing },
          { status: 400 },
        );
      }
      return NextResponse.json(
        {
          error:
            error instanceof Error ? error.message : 'LPページの形式が不正です',
        },
        { status: 400 },
      );
    }
  }
  return NextResponse.json({ exhibitor: updated });
}
