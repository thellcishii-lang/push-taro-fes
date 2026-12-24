// app/ai-connect/[key]/route.ts
// AI接続URL（/ai-connect/{key}）。キー発行時に画面へ出る1つのURLで、
// 主催者・出店者はこれをコピーして自分の AI に渡すだけ。
// AI が開くと、説明（ガイド全文）・実イベントID入りのベースURL・
// キー・最初の一手が入った text/plain の Markdown が返る。
//
// セキュリティ:
// - 認証はURL内のキーそのもの（キー以外に認証は無い）。URLはキーと
//   同じ扱い。サーバー側で保存済みキーと照合し（主催者キーは
//   検索用ハッシュで候補を絞り secret のハッシュで本照合する
//   lib/event-ai-edit.ts の findAiEditKey、出店者の自分専用キーは
//   キー内の eventId / keyId で引いて照合する
//   lib/exhibitor-ai-key.ts の findExhibitorAiKey）、有効なキーでのみ
//   接続情報を返す。接頭辞（pta_ / pte_）で照合先を分ける。
// - 無効・失効済み・期限切れのキーは、理由を区別せず同じ 404 の
//   平文だけを返す（イベントやキーの存在を漏らさない。
//   提示されたキーも本文に映さない）。
// - noindex / nofollow、Cache-Control: no-store、Referrer-Policy:
//   no-referrer で、検索・キャッシュ・参照元にキーを残さない。
// - 取得だけではレート制限を消費せず、最終利用時刻も更新しない
//   （説明を読む行為はAPI利用ではない）。
import { findAiEditKey } from '@/lib/event-ai-edit';
import { findExhibitorAiKey } from '@/lib/exhibitor-ai-key';
import { buildAiConnectDocument } from '@/lib/event-ai-edit-guide';
import { buildExhibitorAiConnectDocument } from '@/lib/exhibitor-ai-guide';
import { resolveAppOrigin } from '@/lib/app-origin';

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
} as const;

const NOT_FOUND_BODY = [
  'この接続URLは使えません。',
  'キーが失効しているか、URLが間違っている可能性があります。',
  '発行した人に、管理画面で新しいキーを発行して、接続URLを渡し直してもらってください。',
  '',
].join('\n');

function plain(body: string, status: number): Response {
  return new Response(body, { status, headers: HEADERS });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  const { key: rawKey } = await params;
  let key = '';
  try {
    key = decodeURIComponent(rawKey ?? '').trim();
  } catch {
    key = '';
  }
  // キーの形から外れるものは照合せず同じ 404 に倒す
  // （発行キーは base64url。空白や長すぎる値はキーではない）。
  if (!key || key.length > 200 || /\s/.test(key)) {
    return plain(NOT_FOUND_BODY, 404);
  }
  const isOrganizerKey = key.startsWith('pta_');
  const isExhibitorKey = key.startsWith('pte_');
  if (!isOrganizerKey && !isExhibitorKey) {
    return plain(NOT_FOUND_BODY, 404);
  }

  // ベースURLは、AI がこのページを開いたのと同じ origin で組み立てる
  // （画面でコピーしたURLのホストと一致させる）。
  let origin = resolveAppOrigin();
  try {
    origin = new URL(request.url).origin;
  } catch {
    // request.url が読めない場合は公開 origin に倒す
  }

  try {
    if (isOrganizerKey) {
      const organizer = await findAiEditKey(key);
      if (organizer) {
        return plain(
          buildAiConnectDocument({ origin, eventId: organizer.eventId, key }),
          200,
        );
      }
    } else {
      const exhibitor = await findExhibitorAiKey(key);
      if (exhibitor) {
        return plain(buildExhibitorAiConnectDocument({ origin, key }), 200);
      }
    }
  } catch (error) {
    // キーはログに残さない。詳細も本文に出さない。
    console.error(
      '[ai-connect] 接続情報の取得に失敗しました:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return plain(
      'いま接続情報を取得できません。時間をおいて、もう一度このURLを開いてください。\n',
      503,
    );
  }

  return plain(NOT_FOUND_BODY, 404);
}
