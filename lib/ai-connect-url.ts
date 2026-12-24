// lib/ai-connect-url.ts
// 「一つのURL」接続形（2026-12-24 石井さん決定）の接続URL組み立て。
// キー発行時に {origin}/ai-connect/{key} を1つ出し、主催者・出店者は
// これをコピーして自分の AI に渡すだけ。AI が開くと説明・ベースURL・
// キーが1つのテキストで返る（app/ai-connect/[key]/route.ts）。
// URL自体がキーそのものなので、扱いはキーと同じ（他人に渡さない）。
//
// 主催者ガイド（lib/event-ai-edit-guide.ts）と出店者ガイド
// （lib/exhibitor-ai-guide.ts）のどちらにも置かず小さな独立ファイルに
// したのは、出店者の消込画面に主催者ガイド全文の文字列を持ち込まない
// ため（初詣・町おこしはガイドファイル内に置いている）。

/** キー発行時に画面へ出す「接続URL」を組み立てる（純粋関数）。 */
export function buildAiConnectUrl(input: {
  origin: string;
  key: string;
}): string {
  const root = input.origin.replace(/\/+$/, '');
  return `${root}/ai-connect/${encodeURIComponent(input.key)}`;
}
