// app/api/ai/v1/me/images/route.ts
// 出店者の自分専用キー: 画像ファイルそのもののアップロード。
// 保存先のイベントはキーから特定する（自分のイベントにだけ
// 保存できる）。返した URL を、プロフィールの chatIconUrl に
// そのまま設定する（画像は URL 参照で、コードに焼き込まない）。
// 保存先: events/{eventId}/ai-uploads/{uuid}.{ext}
// 検証（jpg/png/webp、1枚5MBまで）はチャット画像と同じ
// lib/event-chat.ts の validateChatImage。
// 形式は multipart/form-data（フィールド名 file）で、アプリ内の
// 既存のアップロード API と同じ形。
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getStorage } from 'firebase-admin/storage';
import { requireExhibitorAiKey } from '@/lib/event-auth';
import { aiUploadStoragePath, validateChatImage } from '@/lib/event-chat';
import { recordExhibitorAiLog } from '@/lib/exhibitor-ai-log';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const guard = await requireExhibitorAiKey(request);
  if ('error' in guard) return guard.error;
  const { eventId, exhibitor } = guard;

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
      '画像をアップロードしました。この URL を、設定したい項目（プロフィールの chatIconUrl）にそのまま設定してください。';
    await recordExhibitorAiLog(eventId, {
      keyId: guard.keyId,
      keyLabel: guard.keyLabel,
      exhibitorId: exhibitor.id,
      action: 'upload',
      target: `images/${storagePath}`,
      summary: `画像をアップロードしました（${storagePath}）`,
    });
    return NextResponse.json({ url, storagePath, summary });
  } catch (error) {
    console.error('[ai/me/images] Storage 保存に失敗:', error);
    return NextResponse.json(
      {
        error:
          '画像のアップロードに失敗しました。時間をおいて再試行してください。',
      },
      { status: 500 },
    );
  }
}
