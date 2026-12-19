// lib/event-ai-edit-guide.ts
// 主催者の「AI編集」接続ガイドの本文を組み立てる純粋関数
// （初詣ベース移植 E5。町おこし lib/event-ai-edit-guide.ts と同じ設計を
// FES の項目・文言に適応したもの）。
//
// 主催者は自分の AI に「このURLを読んで接続して」と渡すだけ。
// ガイドは公開ページ（/ai-edit-guide）で text/plain の Markdown として
// 配る。キー自体は載せない（キーは主催者が別途 AI に渡す）。
// 出店者の自分専用キー向けの章は E3 の独立ガイド
// （lib/exhibitor-ai-guide.ts、GET /api/ai/guide）にも置き、ここでは
// 主催者向けに要約と案内を載せる。

/** AI側 API のエンドポイント一覧を origin とイベントIDから組み立てる。 */
export function aiEditEndpoints(origin: string, eventId: string) {
  const eventSegment =
    eventId === '{eventId}' ? eventId : encodeURIComponent(eventId);
  const base = `${origin.replace(/\/+$/, '')}/api/ai/v1/events/${eventSegment}`;
  return {
    summary: base,
    eventSettings: `${base}/event-settings`,
    visitorSettings: `${base}/visitor-settings`,
    chatSettings: `${base}/chat-settings`,
    images: `${base}/images`,
    push: `${base}/push`,
    pushSend: `${base}/push/send`,
    pushCampaign: `${base}/push/{campaignId}`,
    exhibitors: `${base}/exhibitors`,
    exhibitor: `${base}/exhibitors/{exhibitorId}`,
    coupons: `${base}/coupons`,
    coupon: `${base}/coupons/{couponId}`,
    channels: `${base}/channels`,
    channel: `${base}/channels/{channelId}`,
    timetable: `${base}/timetable`,
    timetableEntry: `${base}/timetable/{entryId}`,
    timetableNotify: `${base}/timetable/{entryId}/notify`,
    chatThreads: `${base}/chat/threads`,
    chatThread: `${base}/chat/threads/{threadId}`,
    chatReply: `${base}/chat/threads/{threadId}/reply`,
  };
}

/**
 * 接続ガイドの本文（Markdown）。
 * eventId は主催者のイベントIDに置き換えて使うプレースホルダ入りの
 * 汎用版。origin はこのアプリの公開オリジン。
 */
export function buildAiEditGuide(origin: string): string {
  const root = origin.replace(/\/+$/, '');
  const ep = aiEditEndpoints(root, '{eventId}');
  const exhibitorGuideUrl = `${root}/api/ai/guide`;
  return `# Push-taro FES「AI編集」接続ガイド

このガイドは、Push-taro FES の主催者から運用を頼まれた AI のためのものです。
主催者の代わりに、管理画面で行う運用（イベント設定・来場者画面設定・
チャット設定・プッシュ配信・配信チャンネルの管理・タイムテーブルの管理・
出店者の管理・クーポンの管理・問い合わせチャットの自動返信）を API で行えます。
契約・オプションの申込・変更・解約・支払いは主催者だけの操作です
（このAPIではできません）。会場マップの編集も管理画面だけです
（現状まとめで読み取りはできます）。

## 接続方法

- すべてのリクエストに、ヘッダ \`X-AI-Key: ＜主催者から受け取ったAI編集キー＞\` を付けてください。AI編集キーは \`pta_\` で始まります（チャット用キー \`ptc_\` や出店者の自分専用キー \`pte_\` では接続できません）。
- URL の \`{eventId}\` は、主催者のイベントIDに置き換えてください（主催者に確認してください）。
- リクエスト・レスポンスは JSON です（このガイドだけはテキストです）。
- まずは現状まとめ（GET ${ep.summary}）を取得して、イベントの状態と各コンテンツの件数、出店者の一覧を把握してから編集してください。

## できること（エンドポイント）

| 操作 | メソッドとURL |
|---|---|
| イベントの現状まとめ | GET ${ep.summary} |
| イベント設定の取得・変更（状態の変更は確認必須） | GET / PUT ${ep.eventSettings} |
| 来場者画面設定（表示名・アイコン）の取得・変更 | GET / PUT ${ep.visitorSettings} |
| チャット設定の取得・変更 | GET / PUT ${ep.chatSettings} |
| 画像のアップロード | POST ${ep.images} |
| プッシュの取得・予約作成 | GET / POST ${ep.push} |
| プッシュの即時送信（確認必須） | POST ${ep.pushSend} |
| プッシュの取消・削除（確認必須） | DELETE ${ep.pushCampaign} |
| 出店者の取得・登録 | GET / POST ${ep.exhibitors} |
| 出店者の取得・変更・削除（削除は確認必須） | GET / PATCH / DELETE ${ep.exhibitor} |
| クーポンの取得・作成（作成は確認必須） | GET / POST ${ep.coupons} |
| クーポンの変更・公開/非公開・削除（公開と削除は確認必須） | PUT / DELETE ${ep.coupon} |
| 配信チャンネルの取得・作成・並び替え（削除を含む変更は確認必須） | GET / POST / PUT ${ep.channels} |
| 配信チャンネルの名前変更・削除（削除は確認必須） | PUT / DELETE ${ep.channel} |
| タイムテーブルの取得・作成 | GET / POST ${ep.timetable} |
| タイムテーブルの編集・削除（削除は確認必須） | PATCH / DELETE ${ep.timetableEntry} |
| タイムテーブルの変更通知プッシュ（確認必須） | POST ${ep.timetableNotify} |
| 問い合わせチャットの返信待ち一覧 | GET ${ep.chatThreads} |
| 問い合わせチャットの発言一覧 | GET ${ep.chatThread} |
| 問い合わせチャットへの返信・主催者への回送 | POST ${ep.chatReply} |

## 編集のしかた（対象ごとの注意）

- **イベント設定（event-settings）**: イベント名・開催期間（startDate / endDate）・日次リセット方式と時刻・デフォルト言語・入場用QRの取り込み・主催者リンク（最大3件）・最終レポートのバックアップ保持日数・状態（draft 下書き / live 開催中）です。PUT は送った項目だけを変更します（部分更新）。購読者上限とクーポン上限は契約枠のため、このAPIでは変更できません（送ると 400 が返ります）。**状態の変更（下書き⇔開催中）は主催者の確認が必須です**: 変更内容を提示して確認を取り、\`confirmed: true\` を付けて送ってください（確認が無い場合は 409 と変更内容の要約が返ります）。終了（ended）への変更はできません（終了はスケジューラの終了処理で行われます）。開催期間を変える場合は、開始日が終了日以降にならないよう注意してください。
- **来場者画面設定（visitor-settings）**: 来場者画面の一番上にはイベント名が出て、その下の帯（ヒーロー）には「表示名」が出ます。表示名は主催者が設定する名前で、未設定（\`null\`）の間は帯にもイベント名が出るため、今は両方とも同じ名前になっています（主催者は設定を忘れていることが多いので、知っておいてください）。GET の応答には \`eventName\`・\`bandDisplayName\`（設定値）・\`bandDisplayNameResolved\`（帯に実際に出ている名前）・\`appIconUrl\`（ホーム画面アイコン）が入ります。PUT で \`bandDisplayName\`（60文字まで。\`null\` で未設定に戻る）と \`appIconUrl\`（https の画像URL。\`null\` で既定アイコンに戻る）を変更できます（省略した項目は現在値のままです）。主催者と話す中で、帯の名前を会場名や通称などに変えた方が良さそうなら、「表示名を変更しますか」と提案し、主催者が同意したら変更してください。同意なしに勝手に変えないでください。アイコンの画像は、まず画像アップロード（POST ${ep.images}）で URL を作り、その URL を \`appIconUrl\` に設定してください。
- **チャット設定（chat-settings）**: チャットのオン・オフや表示設定です。GET の応答に \`chat\`（現在値）が含まれます。変更するには PUT のボディに \`chat\` を含めてください（\`chat\` を含めた場合だけ、現在値への部分マージで更新されます。変えたい項目だけ送れば、他は現在値のままです）。項目は \`enabled\`（全体のオンオフ）・\`displayApp\`（来場者画面表示）・\`inquiryEnabled\`（来場者↔主催者）・\`openEnabled\`（全体オープンチャット）・\`shopMode\`（来場者↔出店者: \`off\` / \`free\` / \`paid\`）・\`shopChatPrice\`（有料時の金額・円）・\`shopOpenEnabled\`（出店者オープンチャット）・\`organizerShopEnabled\`（出店者↔主催者）・\`aiAutoReply\`（AI自動返信）・\`organizerComment\`（主催者のひとこと・60文字まで）・\`organizerIconUrl\`（主催者のチャットアイコン画像URL）です。**FESでは出店者チャットの有料モード（\`shopMode: "paid"\`）は使えません**（\`billing_option_required\` で断られます。店舗チャットは無料のみです）。
- **画像のアップロード（images）**: 画像は、URL を用意しなくてもファイルそのものをアップロードできます。POST ${ep.images} に、multipart/form-data でフィールド名 \`file\` に画像を入れて送ると、表示用 URL（\`url\`）が返ります。受け付けは JPEG / PNG / WebP、1枚5MBまでです。アップロードしただけでは画面は変わりません（返った URL を設定項目に設定して初めて差し替わります）。
- **出店者（exhibitors）**: GET で一覧（id・名前・メール・アクセスコード発行済みかどうか・掲載停止状態）が取れます。POST は \`{ "name", "email" }\` で出店者を登録し、ログイン用のアクセスコード（パスワード）がメールアドレス宛てに送られます（コード自体はレスポンスに含まれません。応答の \`mailSent\` で送信成否が分かります）。PATCH は \`name\` / \`email\` の変更だけです（アクセスコードの再発行は管理画面だけです）。DELETE は主催者の確認が必須です（出店者名を提示して確認を取り、\`confirmed: true\` を付けて送ってください）。クーポン・取得/消込記録がある出店者は削除できません（409 と理由が返ります）。
- **クーポン（coupons）**: 作成には \`exhibitorId\`（出店者のID）が必要です。現状まとめの \`exhibitors\` から対象の出店者を選んでください。FES のクーポンに画像はありません（\`title\`・\`description\`・\`keywords\` だけです。タイトルと説明は作成時に自動で多言語に翻訳されます）。**FES のクーポンは作成したその場で来場者に公開されます**（承認待ちの仕組みはありません）。そのため、作成は「発行」の操作として確認カード必須です: まず内容（出店者・タイトル・説明）を主催者に提示して確認を取り、\`confirmed: true\` を付けて送ってください（確認が無い場合は 409 と内容が返ります）。作れる件数にはイベント全体の上限（100件。現状まとめの \`couponCap\`）があります。PUT ではタイトル・説明・キーワードの変更と、公開状態（\`active\`）の切り替えができます。**非公開から公開へ戻す変更（\`active: true\`）は確認必須です**（非公開化 \`active: false\` は確認なしでできます）。DELETE は確認必須で、来場者の取得記録が残っているクーポンは削除できません（409 が返ります。その場合は \`active: false\` で非公開にしてください）。掲載停止中（billingSuspended）の出店者のクーポンは来場者に表示されません（作成自体は止めませんが、応答の要約でその状態を伝えます）。
- **プッシュ（push）**: POST に \`scheduledAt\`（JST の \`YYYY-MM-DDTHH:MM\`、15分刻み・未来の時刻）を付けると予約配信になり、時刻になると自動で送信されます（FES には下書き保存はありません。予約時刻は必須です）。**即時送信**は POST ${ep.pushSend} に \`{ "title", "body", "confirmed": true }\` を送ります。送信は取り消せないため、主催者の確認が必須です（文面を提示して確認を取り、\`confirmed: true\` を付けて送ってください。確認が無い場合は 409 と内容が返ります）。**取消・削除**は DELETE ${ep.pushCampaign} です。予約中は取消（cancelled）になり、取消済み・失敗した配信は削除されます。送信済みは履歴として残るため削除も取消もできません。取消・削除も主催者の確認が必須です。宣伝ファイル（PDF・画像）の添付は管理画面でしかできません。送信されたプッシュは来場者の「お知らせ」にも表示されます。**配信先チャンネル（FES固有）**: POST のボディに \`channelId\` を付けると、そのチャンネルを選んだ来場者だけに届きます（付けない場合は全体配信です）。チャンネルの id は現状まとめの \`channels\` かチャンネル一覧で確認してください。存在しない id は 400 になります。
- **配信チャンネル（channels）**: 来場者が受け取りたい配信を選ぶセグメントです。GET で一覧（id・名前）が取れます。POST \`{ "name" }\` で作成、PUT ${ep.channel} \`{ "name" }\` で名前変更、PUT ${ep.channels} \`{ "channels": [{ "id", "name" }, ...] }\` で並び替えと名前変更をまとめてできます（id を保ったまま送ってください。id の無い項目は新規作成になります）。**削除は確認必須です**: DELETE ${ep.channel}、または PUT で既存チャンネルが消える変更は、そのチャンネルを選んでいる来場者の選択が外れるため、主催者の確認が必要です（確認が無い場合は 409 と削除対象が返ります）。最大件数と名前の長さには上限があります（超えると 400 が返ります）。
- **タイムテーブル（timetable）**: GET で予定一覧が取れます。POST は \`{ "date"（YYYY-MM-DD）, "stage", "startTime"（HH:MM）, "endTime"（HH:MM）, "title", "note"（任意） }\` で作成、PATCH ${ep.timetableEntry} は送った項目だけを変更します。時刻・ステージ・タイトル・日付を変えると、来場者画面で「変更されました」の印が付きます。**編集しても変更通知プッシュは自動では送られません。** 主催者が通知を希望した場合だけ、POST ${ep.timetableNotify} で送ってください（即時送信で取り消せないため確認必須です。確認が無い場合は 409 と文面が返ります。文面は予定から自動生成されます）。DELETE は確認必須です。タイムテーブルは日次リセットの対象外で、イベント終了まで保持されます。
- **問い合わせチャットの自動返信（chat）**: 主催者が「AI自動返信」をオンにしている場合だけ、返信待ちの問い合わせに自動で返信できます（オフだと返信は 403 になります）。手順は、返信待ち一覧（GET ${ep.chatThreads}）を定期的に取得し、付いてくる context（イベント情報・お知らせ・出店者とクーポンの一覧）の範囲で答えられるものにだけ、返信（POST ${ep.chatReply}）してください。**材料に無いことは推測で答えないでください。答えられないもの・判断が要るもの（返金、個別の事情、苦情など）は返信せず、\`{ "escalate": true }\` を送って主催者へ回してください**（回したスレッドは主催者の画面に未読として残ります）。返信は送信者「AI」として記録され、来場者の画面でも AI の返信と分かるよう表示されます。お金や日時の約束など、材料に書かれていない約束はしないでください。

## 必ず守る確認ルール

1. **クーポンを作成・公開する前に、内容（出店者・タイトル・説明）を主催者に提示して、確認を取ってください。** 作成したクーポンはそのまま来場者に公開されます（作成と公開への切り替えは \`confirmed: true\` が必要です）。
2. **プッシュを即時送信する前・予約をセットする前に、文面と配信時刻を主催者に提示して、確認を取ってください。** 即時送信は取り消せません。予約は時刻になると自動で送信されます（取消は DELETE でできますが、取消・削除も主催者の確認が必須です）。
3. **イベントの状態（下書き⇔開催中）を変更する前に、主催者に提示して確認を取ってください**（\`confirmed: true\` が必要です）。開催中にすると来場者の登録が始まります。
4. クーポン・出店者・配信の削除は、対象を主催者に提示して確認を取ってから行ってください（\`confirmed: true\` が必要です）。
5. **契約・オプションの申込・変更・解約・支払いは扱えません**（主催者だけの操作です）。チャンネルの削除とタイムテーブルの削除、タイムテーブルの変更通知プッシュも、対象と文面を主催者に提示して確認を取ってから行ってください（\`confirmed: true\` が必要です）。出店者のアクセスコード再発行、案内PDFの登録、会場マップの編集、購読者上限・クーポン上限の変更は管理画面で行います。頼まれたら管理画面を案内してください。

## 出店者の自分専用キーについて（主催者への案内）

出店者は消込画面のAI連携で自分専用キーを発行し、自分のAIに自社プロフィール（チャットのひとこと・アイコン）と自社クーポンの編集を任せることができます。自分専用キーの権限は本人のレコードだけに限られ、AI編集キーとは別物で互いに通りません（自分専用キーではイベント設定・他社の情報・消込には触れられません）。出店者から「自分のAIで編集したい」と相談されたら、消込画面のAI連携でキーを発行するよう案内してください。出店者のAI向けガイドは ${exhibitorGuideUrl} です。自分専用キーで行われた変更は、このイベントの exhibitorAiLogs に記録されます。

## レスポンスとエラー

- 成功レスポンスには \`summary\`（変更内容の要約）が入っています。作業の報告を主催者にするときは、この要約を使ってください。
- 確認が必要な操作で確認が無い場合は 409 と対象内容（\`confirmationRequired: true\` と要約）が返ります。その内容を主催者に提示して確認を取り、\`confirmed: true\` を付けて再送してください。
- エラーは理由が文章で返ります（\`error\` 項目）。読んで内容を直し、再送してください。同じエラーを繰り返さないでください。
- 401 の場合はキーが失効している可能性があります。再送を繰り返さず、主催者に管理画面（設定のAI設定）でキーの状態を確認してもらってください。
- 429 の場合は利用回数の上限です。レスポンスの \`retryAfterSeconds\` 秒待ってから再試行してください。

## セキュリティ

- AI編集キーは他人に教えないでください。漏れた可能性がある場合は、主催者が管理画面からキーを失効して新しいキーを発行します。
- キーはこのイベントにだけ効きます。他のイベントの編集を頼まれたら、そのイベント用のキーを別途受け取ってください。
`;
}

/**
 * 主催者が自分の AI に一度だけ渡す「接続メッセージ」を組み立てる
 * （純粋関数）。ガイドURLとイベントIDとキーを1つの文にまとめる。
 * キーは発行直後だけ差し込める。
 */
export function buildAiEditConnectionMessage(input: {
  origin: string;
  eventId: string;
  key: string | null;
}): string {
  const root = input.origin.replace(/\/+$/, '');
  const guideUrl = `${root}/ai-edit-guide`;
  const summaryUrl = `${root}/api/ai/v1/events/${encodeURIComponent(input.eventId)}`;
  const keyPart = input.key ?? '＜管理画面で発行したキー＞';
  return [
    '私のイベント（Push-taro FES）の運用をお願いします。',
    '',
    'まず、次の「AI編集 接続ガイド」を読んでください。その接続方法とルールを把握してください。',
    guideUrl,
    '',
    '接続に使う情報は次のとおりです。',
    `- イベントID: ${input.eventId}`,
    `- 最初のアクセス先: ${summaryUrl}`,
    `- AI編集キー（すべてのリクエストに、ヘッダ「X-AI-Key: ${keyPart}」を付けてください）`,
    '',
    'ガイドを読んだら、まず最初のアクセス先（GET）でイベントの現状を確認してください。',
    '進め方や内容でわからないことがあれば、私に聞いてください。',
  ].join('\n');
}
