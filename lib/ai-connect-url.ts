// lib/ai-connect-url.ts
// 「一つのURL」接続形（2026-12-24 石井さん決定）の連携URL組み立て。
// キー発行時に {origin}/ai-connect/{token} を1つ出し、主催者・出店者は
// これをコピーして自分の AI に渡すだけ。そのURL自体が API
// ベースURLになる（DX-taro形）。URL 内はキーそのものではなく
// キーとは別の連携用トークン（lib/ai-connect-token.ts。本文は
// 最初に開いてから30分以内なら何度でも開け、ベースURL接続は
// キーが失効するまで使える）。AI が開くと「接続できています」
// と現在の状態、ガイドURL、ベースURL、ヘッダー形式の代替が
// 返る（app/ai-connect/[key]/route.ts）。キーと同じ扱いにし、
// 他人には渡さない。
//
// 主催者ガイド（lib/event-ai-edit-guide.ts）と出店者ガイド
// （lib/exhibitor-ai-guide.ts）のどちらにも置かず小さな独立ファイルに
// したのは、出店者の消込画面に主催者ガイド全文の文字列を持ち込まない
// ため（初詣・町おこしはガイドファイル内に置いている）。

/** キー発行時に画面へ出す「連携URL」を組み立てる（純粋関数）。 */
export function buildAiConnectUrl(input: {
  origin: string;
  token: string;
}): string {
  const root = input.origin.replace(/\/+$/, '');
  return `${root}/ai-connect/${encodeURIComponent(input.token)}`;
}
