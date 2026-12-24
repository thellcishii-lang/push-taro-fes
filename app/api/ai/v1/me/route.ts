// app/api/ai/v1/me/route.ts
// 出店者の自分専用キー: キーだけで自分の所属と現状まとめを返す
// 発見入口（連携URL形式では {連携URL}/me が最初の一手で、
// {連携URL}/summary・{連携URL}/setup-status もここへ中継される。
// 主催者の setup-status / summary にあたる出店者側の現状まとめ）。
// キーが指す本人（イベント・会社名）と、そのキーでできることの
// 範囲、自分のページのセットアップ状況（表示方式・主写真・
// チャットのひとこと／アイコン・LP必須項目の不足）だけを返す。
// 他社やイベント設定は一切出さない。
// FES には広告主（協賛）の役が無いため、出店者専用。
import { NextResponse } from 'next/server';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import { missingLpSlots } from '@/lib/event-lp-page';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { exhibitor, event } = guard;
  const pageStyle = exhibitor.pageStyle ?? 'standard';
  const hasImage = Boolean(exhibitor.imageUrl);
  const hasChatComment = Boolean(exhibitor.chatComment?.trim());
  const hasChatIcon = Boolean(exhibitor.chatIconUrl);
  const lpMissing = missingLpSlots(exhibitor.lpPage);
  const summary = [
    `出店者「${exhibitor.name}」（イベント「${event.name}」）`,
    pageStyle === 'lp'
      ? '店舗ページはLP風表示です'
      : '店舗ページは従来表示です（LP風表示にできます）',
    `主写真: ${hasImage ? '設定済み' : '未設定'}`,
    `チャットのひとこと: ${hasChatComment ? '設定済み' : '未設定'}`,
    `チャットアイコン: ${hasChatIcon ? '設定済み' : '未設定'}`,
    lpMissing.length > 0
      ? `LP風表示の必須項目の不足: ${lpMissing.join('、')}`
      : 'LP風表示の必須項目はそろっています',
    ...(exhibitor.billingSuspended
      ? ['掲載停止中のため、自社クーポンは来場者に表示されません']
      : []),
  ].join('。');
  const next =
    pageStyle !== 'lp' && lpMissing.length > 0
      ? {
          label: `LP風ページの必須項目（${lpMissing.join('、')}）を出店者に聞いて埋める`,
        }
      : !hasImage
        ? { label: '店舗ページの主写真を出店者に送ってもらう' }
        : null;
  return NextResponse.json({
    event: { id: guard.eventId, name: event.name },
    exhibitor: {
      id: exhibitor.id,
      name: exhibitor.name,
    },
    // 現在の状態の要約（本文の頭や最初の一手でそのまま読める形）。
    summary,
    next,
    setup: {
      pageStyle,
      hasImage,
      hasChatComment,
      hasChatIcon,
      lpMissing,
      billingSuspended: Boolean(exhibitor.billingSuspended),
      chatActive: Boolean(exhibitor.chatActive),
    },
    // このキーでできること（自分のレコードだけ）。
    scope: ['profile', 'coupons', 'images'],
  });
}
