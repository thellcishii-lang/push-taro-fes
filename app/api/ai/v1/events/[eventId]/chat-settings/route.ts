// app/api/ai/v1/events/[eventId]/chat-settings/route.ts
// AI編集: チャット設定の取得・変更（初詣ベース移植 E5）。
// 検証・保存は管理画面のチャット設定 API
// （/api/events/[eventId]/chat/settings）と同じ経路
// （normalizeEventChatSettings → updateEvent）を通す。
// PUT は chat を含めた場合だけ現在値への部分マージで更新する
// （変えたい項目だけ送れば他は現在値のまま。町おこし PR10 と同じ作法）。
// 有料（shopMode='paid'）は出店者課金オプション契約が前提で、
// 無い場合は code='billing_option_required' で断る（契約そのものは
// 管理画面だけ）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { updateEvent } from '@/lib/event-store';
import { normalizeEventChatSettings } from '@/lib/event-chat-settings';
import { findOrganizerByOwnerUid } from '@/lib/organizers';
import {
  recordAiEditLog,
  summarizeChatSettingsDiff,
} from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const organizer = await findOrganizerByOwnerUid(guard.event.ownerUid);
  return NextResponse.json({
    chat: guard.event.chat,
    billingOptionEnabled: organizer?.billingOptionEnabled === true,
  });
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
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: 'リクエスト形式が不正です。JSONで送ってください。' },
      { status: 400 },
    );
  }
  if (body.chat === undefined) {
    return NextResponse.json(
      { error: 'chat が必要です。変更したいチャット設定の項目を指定してください。' },
      { status: 400 },
    );
  }
  if (
    typeof body.chat !== 'object' ||
    body.chat === null ||
    Array.isArray(body.chat)
  ) {
    return NextResponse.json(
      { error: 'チャット設定の形式が不正です' },
      { status: 400 },
    );
  }

  let chat;
  try {
    chat = normalizeEventChatSettings({
      ...guard.event.chat,
      ...(body.chat as Record<string, unknown>),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '入力内容が不正です。内容を直して再送してください。',
      },
      { status: 400 },
    );
  }

  // 出店者チャットを有料にする場合は課金オプション契約が前提
  // （管理画面のチャット設定と同じゲート）。
  if (chat.shopMode === 'paid') {
    const organizer = await findOrganizerByOwnerUid(guard.event.ownerUid);
    if (!organizer?.billingOptionEnabled) {
      return NextResponse.json(
        {
          error:
            'FESでは出店者チャットの有料モードは使えません。店舗チャットは無料のみです。',
          code: 'billing_option_required',
        },
        { status: 400 },
      );
    }
  }

  const changes = summarizeChatSettingsDiff(guard.event.chat, chat);
  try {
    await updateEvent(eventId, { chat });
  } catch (error) {
    console.error('[ai/chat-settings] 保存に失敗:', error);
    return NextResponse.json(
      { error: 'チャット設定の保存に失敗しました。時間をおいて再試行してください。' },
      { status: 500 },
    );
  }

  const summary =
    changes.length > 0 ? changes.join('／') : 'チャット設定に変更はありませんでした';
  await recordAiEditLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    action: 'update',
    target: 'chat-settings',
    summary,
  });
  return NextResponse.json({ chat, changes, summary });
}
