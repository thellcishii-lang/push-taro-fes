// lib/app-origin.ts
// アプリの公開 origin と、イベント配下の公開 URL の組み立て。
//
// もとは lib/exhibitor-access.ts（サーバー専用）にあったが、主催者コンソール
// （クライアント側）でも来場者ページ URL が必要になったため、サーバー専用
// コードを含まない共有 lib に切り出した。lib/exhibitor-access.ts は互換の
// ため APP_ORIGIN / resolveAppOrigin を re-export している。

import { DEFAULT_APP_ORIGIN } from './variant-identity';

/**
 * 本番の App Hosting origin（本家側 lib/event-provisioning.ts の定数と同じ値）。
 * 値は lib/variant-identity のプロジェクト ID から導出する（直書きすると
 * フォーク時にコピー元の URL が残る事故のもとになるため）。
 * 将来の独自ドメイン化に備え、環境変数 NEXT_PUBLIC_APP_ORIGIN があれば
 * そちらを優先する（末尾のスラッシュは取り除く）。
 */
export const APP_ORIGIN = DEFAULT_APP_ORIGIN;

export function resolveAppOrigin(): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_ORIGIN?.trim();
  return (fromEnv || APP_ORIGIN).replace(/\/+$/, '');
}

/**
 * 外部に見せてよい公開ホストか。App Hosting の内部ホスト
 * （0.0.0.0:8080 等）や localhost・IP アドレスは公開 URL に
 * 絶対に出さない（2026-12-24 町おこし実機報告: 連携URL本文に
 * 内部 origin が漏れて AI が接続できなかった）。
 */
function isPublicHost(host: string): boolean {
  const hostname = host.split(':')[0]?.trim().toLowerCase() ?? '';
  if (!hostname || hostname === 'localhost' || !hostname.includes('.')) {
    return false;
  }
  // IPv4 / IPv6 リテラルは内部アドレスの可能性があるため公開扱いしない
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) {
    return false;
  }
  return hostname
    .split('.')
    .every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label));
}

/**
 * リクエストから「外部に見せる公開 origin」を決める。
 * request.url の origin は App Hosting 内部のホスト（0.0.0.0:8080）
 * になることがあるため、そのまま表示・配布用 URL に使わない。
 * 優先順: NEXT_PUBLIC_APP_ORIGIN → 転送ヘッダーの公開ホスト →
 * request.url の公開ホスト → 本番 App Hosting origin。
 */
export function resolvePublicOrigin(request: Request): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_ORIGIN?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');

  const forwardedHost = (request.headers.get('x-forwarded-host') ?? '')
    .split(',')[0]
    ?.trim();
  if (forwardedHost && isPublicHost(forwardedHost)) {
    return `https://${forwardedHost.toLowerCase()}`;
  }
  try {
    const url = new URL(request.url);
    if (isPublicHost(url.host)) {
      return `https://${url.host.toLowerCase()}`;
    }
  } catch {
    // 読めなければ本番 origin に倒す
  }
  return APP_ORIGIN;
}

/**
 * サーバー内部で自アプリの API を叩くための origin。
 * App Hosting では request.url が https://0.0.0.0:8080 のような
 * 内部ホストになり、そのまま fetch すると平文 HTTP で待ち受けている
 * 自プロセスへ TLS で接続しようとして失敗する（2026-12-24
 * 町おこし: 連携URLの続きパス中継がこれで落ちた）。内部ホストの
 * ときは http://127.0.0.1:{port} へ倒し、公開ホストのときは
 * そのまま使う。
 */
export function resolveInternalOrigin(request: Request): string {
  try {
    const url = new URL(request.url);
    if (isPublicHost(url.host)) {
      return `https://${url.host.toLowerCase()}`;
    }
    const port = url.port || process.env.PORT?.trim() || '8080';
    return `http://127.0.0.1:${port}`;
  } catch {
    return resolveAppOrigin();
  }
}

/** 来場者ページ（登録・クーポン画面）の URL。主催者向け登録用 QR の飛び先。 */
export function eventVisitorUrl(eventId: string): string {
  return `${resolveAppOrigin()}/e/${encodeURIComponent(eventId)}`;
}
