// app/ai-connect/[key]/route.ts
// AI連携URL（/ai-connect/{token}）。キー発行時に画面へ出る1つのURLで、
// 主催者・出店者はこれをコピーして自分の AI に渡すだけ。
// AI が開くと、元の「接続メッセージ」そのものだけが返る
// （buildAiEditConnectionMessage /
// buildExhibitorAiConnectionMessage。ガイドURL・実イベントID入りの
// ベースURL・実キーと X-AI-Key 行・最初の一手）。ガイド全文は
// 載せない（メッセージ中のガイドURL先で読む）。冒頭の注意書き等の
// 追加文も付けない（2026-12-24 石井さん: 連携URLのページの書き方で
// 伝わり方が壊れた。DX-taro と同じく URL だけ渡せば伝わる形にする）。
// 既定は text/plain。Accept に text/html だけを指定する取得者
// （ブラウザや一部の AI のページ取得）には、同じ本文を最小限の
// HTML（<pre>）で返す（見える本文は接続メッセージそのものだけ。
// 消費・404・ヘッダの扱いは形式によらず同じ）。
//
// 1回限り・24時間期限（2026-12-24 石井さん決定）:
// - URL 内はキーそのものではなく、キーに紐付く別トークン
//   （lib/ai-connect-token.ts）。最初に成功した取得で消費され、
//   以後・期限切れ・キー失効はすべて理由を区別しない同じ 404。
// - HEAD とプリフェッチ（Sec-Purpose / Purpose 等）では消費しない。
//   有効かどうかも明かさない（常に同じ空の応答）。
//
// セキュリティ:
// - 認証はURL内のトークンそのもの。保存は secret のハッシュのみで、
//   キー平文はトークン secret 由来の鍵で暗号化して保存され、
//   消費時に1回だけ復元されて暗号文は消える。
// - 無効・消費済み・期限切れ・失効済みは、理由を区別せず同じ 404 の
//   平文だけを返す（イベントやキーの存在を漏らさない。
//   提示されたトークンも本文に映さない）。
// - noindex / nofollow、Cache-Control: no-store、Referrer-Policy:
//   no-referrer で、検索・キャッシュ・参照元にトークンを残さない。
// - レート制限は消費せず、最終利用時刻も更新しない
//   （説明を読む行為はAPI利用ではない）。
import { consumeAiConnectToken } from '@/lib/ai-connect-token';
import { buildAiEditConnectionMessage } from '@/lib/event-ai-edit-guide';
import { buildExhibitorAiConnectionMessage } from '@/lib/exhibitor-ai-guide';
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
  'この連携URLは使えません。',
  '連携用URLは1度だけ開けるリンクで、発行から24時間で期限切れになります。',
  '発行した人に、管理画面（AI連携）で新しい連携URLを発行して、渡し直してもらってください。',
  '',
].join('\n');

function plain(body: string, status: number): Response {
  return new Response(body, { status, headers: HEADERS });
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Accept が text/html を求め、text/plain を求めていない取得者か。
 * ブラウザや、HTML 前提でページを読む AI の取得がこれにあたる。
 */
function wantsHtml(request: Request): boolean {
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  return accept.includes('text/html') && !accept.includes('text/plain');
}

/** 同じ本文を最小限の HTML で返す（本文は <pre> にそのまま入る）。 */
function htmlDocument(body: string): Response {
  const html = [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="robots" content="noindex, nofollow">',
    '</head>',
    '<body>',
    `<pre>${escapeHtml(body)}</pre>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return new Response(html, {
    status: 200,
    headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** プリフェッチ取得か（消費してはいけない取得）。 */
function isPrefetch(request: Request): boolean {
  const purpose = [
    request.headers.get('sec-purpose'),
    request.headers.get('purpose'),
    request.headers.get('x-purpose'),
    request.headers.get('x-moz'),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('prerender')) {
    return true;
  }
  return request.headers.get('next-router-prefetch') === '1';
}

/**
 * HEAD では消費しない。有効かどうかも明かさず、常に同じ空の応答を
 * 返す（リンク確認・プレビュー取得で1回分を潰さないため）。
 */
export async function HEAD(): Promise<Response> {
  return new Response(null, { status: 200, headers: HEADERS });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  // プリフェッチでは消費せず、有効かどうかも明かさない。
  if (isPrefetch(request)) {
    return new Response(null, { status: 204, headers: HEADERS });
  }
  const { key: rawToken } = await params;
  let token = '';
  try {
    token = decodeURIComponent(rawToken ?? '').trim();
  } catch {
    token = '';
  }
  // トークンの形から外れるものは照合せず同じ 404 に倒す
  // （旧形式のキー入りURLもここで倒れる。再発行が必要）。
  if (!token || token.length > 300 || /\s/.test(token)) {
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
    const consumed = await consumeAiConnectToken(token);
    if (!consumed) {
      return plain(NOT_FOUND_BODY, 404);
    }
    // 本文は接続メッセージそのものだけ（追加文・ガイド全文なし）。
    const body =
      consumed.kind === 'organizer'
        ? buildAiEditConnectionMessage({
            origin,
            eventId: consumed.eventId,
            key: consumed.key,
          })
        : buildExhibitorAiConnectionMessage({
            origin,
            eventId: consumed.eventId,
            key: consumed.key,
          });
    return wantsHtml(request) ? htmlDocument(body) : plain(body, 200);
  } catch (error) {
    // トークンはログに残さない。詳細も本文に出さない。
    console.error(
      '[ai-connect] 接続情報の取得に失敗しました:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return plain(
      'いま接続情報を取得できません。時間をおいて、もう一度このURLを開いてください。\n',
      503,
    );
  }
}
