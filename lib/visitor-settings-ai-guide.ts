// lib/visitor-settings-ai-guide.ts
// 主催者の AI（AI編集キーで接続）向け、来場者画面設定の
// 接続ガイド（初詣ベース移植 E4、E5 で AI編集キーへ移行）。
//
// 主催者ガイド全体は lib/event-ai-edit-guide.ts（/ai-edit-guide）に
// 取り込んだが、この章はイベントID入りの URL で配信する独立ガイド
// （GET /api/ai/v1/events/[eventId]/visitor-settings/guide）としても
// 残す（管理画面の案内リンクがこの URL を指すため）。
//
// ガイドは接続した AI が読む文章。エンドポイントの URL は
// origin と eventId から組み立てる（純粋関数）。

/** 来場者画面設定の AI 向けガイド本文を組み立てる（純粋関数）。 */
export function buildVisitorSettingsAiGuide(
  origin: string,
  eventId: string,
): string {
  const root = origin.replace(/\/+$/, '');
  const settings = `${root}/api/ai/v1/events/${eventId}/visitor-settings`;
  const images = `${root}/api/ai/v1/events/${eventId}/images`;
  return `# 来場者画面の設定（帯の表示名・ホーム画面アイコン）

主催者の AI編集キー（管理画面の設定のAI設定で発行された \`pta_\` 形のキー）で
接続した AI は、来場者画面の設定を読み書きできます。
すべてのリクエストに、ヘッダ \`X-AI-Key: ＜主催者から受け取ったキー＞\`
を付けてください。その他の運用（イベント設定・プッシュ・出店者・
クーポン・課金・チャット）については、AI編集の接続ガイド
（${root}/ai-edit-guide）を読んでください。

## 帯の表示名（bandDisplayName）

来場者画面の一番上にはイベント名が出て、その下の帯（ヒーロー）には
「表示名」が出ます。表示名は主催者が設定する名前で、未設定
（\`null\`）の間は帯にもイベント名が出るため、今は両方とも同じ
名前になっています（主催者は設定を忘れていることが多いので、
知っておいてください）。

- 読み取り: GET ${settings}
  応答には \`eventName\`（イベント名）、\`bandDisplayName\`
  （設定値。未設定は \`null\`）、\`bandDisplayNameResolved\`
  （帯に実際に出ている名前）、\`appIconUrl\`（ホーム画面
  アイコンの画像URL。未設定は \`null\`）が入ります。
- 変更: PUT ${settings} に \`{ "bandDisplayName": "新しい名前" }\`
  を送ります（60文字まで。改行は空白に寄せられます）。
  \`null\` を送ると未設定＝イベント名表示に戻ります。
  PUT で \`bandDisplayName\` を省略すると現在値を維持します。

主催者と話す中で、帯の名前を会場名や通称などに変えた方が
良さそうなら、「表示名を変更しますか」と提案し、主催者が
同意したら変更してください。同意なしに勝手に変えないでください。

## ホーム画面アイコン（appIconUrl）

来場者がこのイベントのページをスマホのホーム画面に追加したときに
出るアイコンです。GET ${settings} で現在の設定が読めます。
変更は PUT ${settings} に \`{ "appIconUrl": "https://…" }\` を
送ります（\`null\` で既定アイコンに戻ります。省略で現在値維持）。
画像ファイルから設定する場合は、まず POST ${images} に
multipart/form-data（フィールド名 \`file\`）で画像を送って URL を
作り、その URL を \`appIconUrl\` に設定してください。
主催者が管理画面の設定画面（来場者画面設定）で画像を選んで
変更することもできます。
`;
}
