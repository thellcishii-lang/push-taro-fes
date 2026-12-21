// app/api/ai/v1/me/profile/route.ts
// 出店者の自分専用キー: 自分のプロフィールの取得・変更。
// 対象は自分のレコードだけ（キーから特定した本人）。
// FES の出店者プロフィールは、チャットのひとこと（chatComment）・
// チャットアイコン（chatIconUrl）・表示言語（lang）。変更は送った
// 項目だけを書き換え、出店者画面の保存と同じ検証・同じ保存
// （validateShopChatComment / updateExhibitorChatProfile /
// updateExhibitorLanguage）を通す。
// 会社名・ログイン用メールアドレス・掲載停止（billingSuspended）・
// チャットの有効化（chatActive）は主催者・システムが管理するため
// ここでは変えられない（送ると 400 で案内する）。クーポンは
// /api/ai/v1/me/coupons 側で扱う。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import {
  updateExhibitorChatProfile,
  updateExhibitorLanguage,
  updateExhibitorLpPage,
  type EventExhibitor,
} from '@/lib/event-coupon';
import { LpGateError, resolveLpPatch } from '@/lib/event-lp-page';
import { validateShopChatComment } from '@/lib/event-chat-settings';
import { normalizeChatIconUrl } from '@/lib/event-chat';
import { isLocale } from '@/lib/i18n';
import { recordExhibitorAiLog } from '@/lib/exhibitor-ai-log';

export const dynamic = 'force-dynamic';

/** このキーで変更できる項目。 */
const WRITABLE_FIELDS = [
  'chatComment',
  'chatIconUrl',
  'lang',
  'imageUrl',
  'lpPage',
  'pageStyle',
] as const;

/** 主催者・システム管理で変更できない項目（送ると案内する）。 */
const ORGANIZER_FIELDS = [
  'name',
  'email',
  'billingSuspended',
  'chatActive',
  'accessCode',
  'hasAccessCode',
] as const;

function profileOf(exhibitor: EventExhibitor) {
  return {
    id: exhibitor.id,
    name: exhibitor.name,
    chatComment: exhibitor.chatComment,
    chatIconUrl: exhibitor.chatIconUrl,
    lang: exhibitor.lang,
    imageUrl: exhibitor.imageUrl,
    lpPage: exhibitor.lpPage,
    pageStyle: exhibitor.pageStyle,
    // 読み取り専用の状態（AI が出店者に説明できるように出す）。
    billingSuspended: exhibitor.billingSuspended,
    chatActive: exhibitor.chatActive,
  };
}

export async function GET(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  return NextResponse.json({ profile: profileOf(guard.exhibitor) });
}

export async function PATCH(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor } = guard;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }

  const organizerField = ORGANIZER_FIELDS.find(
    (field) => body[field] !== undefined,
  );
  if (organizerField) {
    return NextResponse.json(
      {
        error: `「${organizerField}」は主催者が管理する項目のため、このキーでは変更できません。変更できるのは ${WRITABLE_FIELDS.join('・')} です。`,
      },
      { status: 400 },
    );
  }
  const touches = WRITABLE_FIELDS.filter((field) => body[field] !== undefined);
  if (touches.length === 0) {
    return NextResponse.json(
      {
        error: `変更する項目がありません。${WRITABLE_FIELDS.join('・')} のいずれかを送ってください。`,
      },
      { status: 400 },
    );
  }

  const updated = { ...exhibitor };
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
    let chatIconUrl: string | null | undefined;
    if (body.chatIconUrl !== undefined) {
      try {
        chatIconUrl = normalizeChatIconUrl(body.chatIconUrl);
      } catch (error) {
        return NextResponse.json(
          {
            error:
              error instanceof Error
                ? error.message
                : 'アイコン画像の形式が不正です',
          },
          { status: 400 },
        );
      }
    }
    await updateExhibitorChatProfile(eventId, exhibitor.id, {
      chatComment,
      chatIconUrl,
    });
    if (chatComment !== undefined) updated.chatComment = chatComment;
    if (chatIconUrl !== undefined) updated.chatIconUrl = chatIconUrl;
  }
  if (body.lang !== undefined) {
    if (!isLocale(body.lang)) {
      return NextResponse.json(
        { error: '対応していない言語です（ja / en / zh / ko）' },
        { status: 400 },
      );
    }
    await updateExhibitorLanguage(eventId, exhibitor.id, body.lang);
    updated.lang = body.lang;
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

  const summary = `自分のプロフィールを変更しました（「${exhibitor.name}」・${touches.join('・')}）`;
  await recordExhibitorAiLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    exhibitorId: exhibitor.id,
    action: 'update',
    target: `exhibitors/${exhibitor.id}`,
    summary,
  });
  return NextResponse.json({ profile: profileOf(updated), summary });
}
