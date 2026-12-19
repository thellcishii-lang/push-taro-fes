// app/api/ai/v1/events/[eventId]/event-settings/route.ts
// AI編集: イベント設定の取得・変更（初詣ベース移植 E5）。
// 変更できる項目は管理画面のイベント更新 API
// （/api/events/[eventId] の PATCH）と同じ範囲:
// イベント名・開催期間・日次リセット方式と時刻・デフォルト言語・
// 入場用QRの取り込み・主催者リンク・バックアップ保持日数・状態。
// 購読者上限とクーポン上限は契約枠のため対象外（送ると 400）。
// 保存は管理画面と同じ updateEvent を通す（検証もそちら側）。
// 状態の変更（下書き⇔開催中）は来場者の登録開始・停止に触れるため
// 主催者の確認（confirmed: true）が無ければ実行しない（409＋要約）。
// 終了（ended）への変更はできない（終了処理経由のみ）。
import { NextResponse } from 'next/server';
import { requireAiEditKey } from '@/lib/event-auth';
import { getEvent, updateEvent, type UpdateEventInput } from '@/lib/event-store';
import {
  pickAiEventSettings,
  recordAiEditLog,
  summarizeEventSettingsDiff,
  type AiEventSettings,
} from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

const EDITABLE_FIELDS = [
  'name',
  'startDate',
  'endDate',
  'resetMode',
  'resetTime',
  'defaultLocale',
  'admissionQrEnabled',
  'links',
  'backupRetentionDays',
  'status',
] as const;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  return NextResponse.json({
    settings: pickAiEventSettings(guard.event),
    // 契約枠（読み取り専用。変更は運営側のみ）
    couponCap: guard.event.couponCap,
    subscriberCap: guard.event.subscriberCap,
  });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ eventId: string }> },
) {
  const { eventId } = await params;
  const guard = await requireAiEditKey(request, eventId);
  if ('error' in guard) return guard.error;
  const event = guard.event;

  if (event.finalizedAt) {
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

  // 契約枠は AI編集の対象外（管理画面でも主催者は変更できない）
  if (body.subscriberCap !== undefined || body.couponCap !== undefined) {
    return NextResponse.json(
      {
        error:
          '購読者上限とクーポン上限は契約枠のため、AI編集では変更できません。変更が必要な場合は運営へご相談ください。',
      },
      { status: 400 },
    );
  }

  const patch: Record<string, unknown> = {};
  for (const field of EDITABLE_FIELDS) {
    if (body[field] !== undefined) patch[field] = body[field];
  }
  if (Object.keys(patch).length === 0) {
    return NextResponse.json(
      { error: '変更項目がありません。変更したい項目を指定してください。' },
      { status: 400 },
    );
  }

  // 個別の検証（保存時の検証は updateEvent でもかかる）
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) {
      return NextResponse.json(
        { error: 'イベント名が必要です' },
        { status: 400 },
      );
    }
    patch.name = patch.name.trim();
  }
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  for (const field of ['startDate', 'endDate'] as const) {
    if (patch[field] !== undefined) {
      if (typeof patch[field] !== 'string' || !datePattern.test(patch[field] as string)) {
        return NextResponse.json(
          { error: '開催日は YYYY-MM-DD の形式で指定してください' },
          { status: 400 },
        );
      }
    }
  }
  // 片方だけの変更でも、現在値と合わせた前後関係を検証する
  const nextStart = (patch.startDate as string | undefined) ?? event.startDate;
  const nextEnd = (patch.endDate as string | undefined) ?? event.endDate;
  if (nextEnd < nextStart) {
    return NextResponse.json(
      { error: '終了日は開始日以降を指定してください' },
      { status: 400 },
    );
  }
  if (
    patch.resetMode !== undefined &&
    patch.resetMode !== 'full-daily' &&
    patch.resetMode !== 'keep-phones'
  ) {
    return NextResponse.json(
      { error: 'リセット方式は full-daily または keep-phones で指定してください' },
      { status: 400 },
    );
  }
  if (
    patch.backupRetentionDays !== undefined &&
    (typeof patch.backupRetentionDays !== 'number' ||
      !Number.isInteger(patch.backupRetentionDays) ||
      patch.backupRetentionDays < 0)
  ) {
    return NextResponse.json(
      { error: 'バックアップ保持日数は0以上の整数で指定してください' },
      { status: 400 },
    );
  }
  // status='ended' は終了処理（データ消去）経由でのみ遷移させる
  if (patch.status === 'ended') {
    return NextResponse.json(
      { error: '終了はスケジューラの終了処理でのみ行われます' },
      { status: 400 },
    );
  }
  if (
    patch.status !== undefined &&
    patch.status !== 'draft' &&
    patch.status !== 'live'
  ) {
    return NextResponse.json(
      { error: '状態は draft（下書き）または live（開催中）で指定してください' },
      { status: 400 },
    );
  }

  const before = pickAiEventSettings(event);
  const after: AiEventSettings = {
    ...before,
    ...(patch as Partial<AiEventSettings>),
  };
  const changes = summarizeEventSettingsDiff(before, after);

  // 状態の変更は主催者の確認が必須
  const statusChanged =
    patch.status !== undefined && patch.status !== event.status;
  if (statusChanged && body.confirmed !== true) {
    const summary = changes.join('／');
    return NextResponse.json(
      {
        error:
          'イベントの状態変更は主催者の確認が必要です。変更内容を主催者に提示して確認を取り、confirmed: true を付けて再送してください。',
        confirmationRequired: true,
        pendingSettings: after,
        changes,
        summary,
      },
      { status: 409 },
    );
  }

  try {
    await updateEvent(eventId, patch as UpdateEventInput);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'イベント設定の保存に失敗しました。時間をおいて再試行してください。',
      },
      { status: 400 },
    );
  }

  const updated = await getEvent(eventId);
  const summary =
    changes.length > 0 ? changes.join('／') : 'イベント設定に変更はありませんでした';
  await recordAiEditLog(eventId, {
    keyId: guard.keyId,
    keyLabel: guard.keyLabel,
    action: 'update',
    target: 'event-settings',
    summary,
  });
  return NextResponse.json({
    settings: updated ? pickAiEventSettings(updated) : after,
    changes,
    summary,
  });
}
