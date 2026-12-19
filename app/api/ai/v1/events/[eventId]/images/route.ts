// app/api/ai/v1/events/[eventId]/images/route.ts
// AI編集: 画像ファイルそのもののアップロード（初詣ベース移植 E5）。
// 保存先はキーで認証したイベント（events/{eventId}/ai-uploads/...。
// 出店者の自分専用キーのアップロードと同じ置き場・同じ検証）。
// 返した URL を、設定したい項目（来場者画面設定の appIconUrl、
// チャット設定の organizerIconUrl）にそのまま設定する
// （画像は URL 参照で、コードに焼き込まない）。
// 形式は multipart/form-data（フィールド名 file）。
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getStorage } from 'firebase-admin/storage';
import { requireAiEditKey } from '@/lib/event-auth';
import { aiUploadStoragePath, validateChatImage } from '@/lib/event-chat';
import { recordAiEditLog } from '@/lib/event-ai-edit';

export const dynamic = 'force-dynamic';

export async function POST(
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

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      {
        error:
          'リクエスト形式が不正です。multipart/form-data で、file フィールドに画像を入れて送ってください。',
      },
      { status: 400 },
    );
  }
  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      {
        error:
          '画像ファイルが必要です。multipart/form-data の file フィールドで送ってください。',
      },
      { status: 400 },
    );
  }

  const validation = validateChatImage({
    contentType: file.type,
    size: file.size,
  });
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const storagePath = aiUploadStoragePath(
    eventId,
    `${randomUUID()}.${validation.extension}`,
  );
  try {
    const bucket = getStorage().bucket();
    const storedFile = bucket.file(storagePath);
    const buffer = Buffer.from(await file.arrayBuffer());
    await storedFile.save(buffer, {
      metadata: { contentType: file.type },
    });
    await storedFile.makePublic();
    const url = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
    const summary =
      '画像をアップロードしました。この URL を、設定したい項目（来場者画面設定の appIconUrl、チャット設定の organizerIconUrl）にそのまま設定してください。';
    await recordAiEditLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      action: 'upload',
      target: `images/${storagePath}`,
      summary: `画像をアップロードしました（${storagePath}）`,
    });
    return NextResponse.json({ url, storagePath, summary });
  } catch (error) {
    console.error('[ai/images] Storage 保存に失敗:', error);
    return NextResponse.json(
      {
        error:
          '画像のアップロードに失敗しました。時間をおいて再試行してください。',
      },
      { status: 500 },
    );
  }
}
