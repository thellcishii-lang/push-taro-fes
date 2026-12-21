// lib/event-setup-status.ts
// ガイド付きセットアップ用の「セットアップ状況」導出（純粋関数）。
//
// 主催者が AI を連携した直後、AI が「まず何からやるか」を判断できるよう、
// イベントの実データからセットアップ項目ごとの完了／未完了を導く。
// AI は未完了の項目を順に質問し、答えを既存の編集 API で書き込み、
// 画像はチャットで受け取って画像アップロード API 経由で置く。
// 項目の並びが、そのまま質問の順番になる。
//
// FES の実項目に合わせた構成（タイムテーブル・配信チャンネル・
// 会場マップ・クーポンカタログ等）。集金（出店料の集金）は EVENT の
// 担当のため項目に入れない。プッシュは FES に下書きが無いため、
// 予約プッシュの項目として扱う。

import type { EventConfig } from './event';

export type SetupItemStatus = 'done' | 'missing';

/** 項目の進め方。ai = AI が編集 API で書ける / console = 主催者の管理画面操作が要る / image = 画像の受け渡しが要る。 */
export type SetupItemVia = 'ai' | 'console' | 'image';

export interface SetupItem {
  key: string;
  label: string;
  status: SetupItemStatus;
  /** 必須項目かどうか。任意項目は未完了でも next の優先度が下がる。 */
  required: boolean;
  via: SetupItemVia;
  /** 現在の状態の短い説明（件数や設定値など）。 */
  detail: string;
  /** 未完了のときに何が必要か（AI が主催者に聞くこと・やること）。 */
  hint: string;
}

export interface SetupCounts {
  exhibitors: number;
  coupons: number;
  activeCoupons: number;
  timetableEntries: number;
  infoPdfs: number;
  pushScheduled: number;
  pushSent: number;
}

export interface SetupStatus {
  items: SetupItem[];
  /** 次に進めるべき項目（必須の未完了を優先）。全て完了なら null。 */
  next: SetupItem | null;
  progress: { done: number; total: number; requiredDone: number; requiredTotal: number };
  /** 主催者に見せる画面へのリンク（来場者画面・管理画面）。 */
  links: { visitor: string; console: string };
}

/**
 * イベントの実データと件数から、セットアップ状況を導く。
 * origin は主催者に見せるリンク組み立て用（このアプリの公開オリジン）。
 */
export function deriveSetupStatus(
  event: EventConfig,
  counts: SetupCounts,
  origin: string,
): SetupStatus {
  const root = origin.replace(/\/+$/, '');

  const items: SetupItem[] = [
    {
      key: 'name',
      label: 'イベント名',
      status: event.name.trim().length > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail:
        event.name.trim().length > 0
          ? `「${event.name}」${event.bandDisplayName ? `（表示名: ${event.bandDisplayName}）` : ''}`
          : '未設定',
      hint: 'イベント名（フェスの名前）を聞いてください。変更する場合はイベント設定（event-settings）で保存できます（保存前に内容を提示して確認を取ってください）。',
    },
    {
      key: 'period',
      label: '開催期間',
      status:
        event.startDate.trim().length > 0 && event.endDate.trim().length > 0
          ? 'done'
          : 'missing',
      required: true,
      via: 'ai',
      detail: `${event.startDate} 〜 ${event.endDate}`,
      hint: '開催期間（開始日と終了日）を聞いてください。変更する場合はイベント設定（event-settings）で保存できます。開始日が終了日以降にならないよう注意してください。',
    },
    {
      key: 'timetable',
      label: 'タイムテーブル',
      status: counts.timetableEntries > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${counts.timetableEntries} 件`,
      hint: '各ステージの出演順（日付・ステージ名・開始/終了時刻・出演者名）を聞いてください。主催者の言葉から AI がタイムテーブルの下書きを作り、確認後にタイムテーブル API で登録してください。時刻の変更通知プッシュは自動では送られません（主催者が希望したときだけ送ってください）。',
    },
    {
      key: 'exhibitors',
      label: '出店者の登録',
      status: counts.exhibitors > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${counts.exhibitors} 件`,
      hint: '出店するお店（フード・物販等）の名前とメールアドレスを聞いてください。登録は内容を提示して主催者の確認を得てから行い、ログイン用のアクセスコードはメールで送られます（コード自体はレスポンスに含まれません）。',
    },
    {
      key: 'coupons',
      label: 'クーポン（カタログ）',
      status: counts.coupons > 0 ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail: `${counts.coupons} 件（公開中 ${counts.activeCoupons} 件）`,
      hint: '最初のお店のクーポン内容（タイトル・説明）を聞いてください。FES のクーポンに画像はありません。文章は AI が整えて提案し、内容を提示して確認を取ってから作成してください（作ったその場で来場者に公開されます）。',
    },
    {
      key: 'channels',
      label: '配信チャンネル',
      status: event.channels.length > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail:
        event.channels.length > 0
          ? `${event.channels.length} 件（${event.channels.map((c) => c.name).join('、')}）`
          : '未設定（全体配信のみ）',
      hint: '来場者が受け取りたい配信を選べるチャンネル（例: ステージ別・フード情報）を作るか聞いてください。チャンネル名の候補は AI が提案し、主催者に選んでもらってからチャンネル API で作成してください。不要なら全体配信のままで構いません。',
    },
    {
      key: 'venueMap',
      label: '会場マップ',
      status: event.venueMap !== null ? 'done' : 'missing',
      required: false,
      via: 'console',
      detail:
        event.venueMap !== null
          ? `設定済み（ピン ${event.pins.length} 件）`
          : '未設定',
      hint: '会場マップ（中心位置と、ステージ・フード・トイレ等のピン）を使うか聞いてください。マップの編集は管理画面だけで行えます。管理画面への直行リンクを渡し、「設定画面の会場マップで中心を合わせてピンを置いて保存してください」と1手順ずつ案内してください。保存したらセットアップ状況を取り直して完了になったか確認してください。',
    },
    {
      key: 'displayName',
      label: '表示名（来場者画面の帯）',
      status:
        event.bandDisplayName !== null &&
        event.bandDisplayName.trim().length > 0
          ? 'done'
          : 'missing',
      required: false,
      via: 'ai',
      detail:
        event.bandDisplayName !== null &&
        event.bandDisplayName.trim().length > 0
          ? event.bandDisplayName
          : '未設定（イベント名がそのまま出ます）',
      hint: '来場者画面の帯に出す表示名の候補をイベント名から AI が提案し、主催者に選んでもらってください。決まったら来場者画面設定（visitor-settings）の bandDisplayName に入れてください。',
    },
    {
      key: 'appIcon',
      label: 'ホーム画面アイコン',
      status: event.appIconUrl !== null ? 'done' : 'missing',
      required: false,
      via: 'image',
      detail: event.appIconUrl !== null ? '設定済み' : '未設定（既定アイコン）',
      hint: '主催者に「ホーム画面アイコンに使う画像をこのチャットに送ってください」と頼み、受け取った画像を画像アップロード API でアップロードして、返った URL を来場者画面設定（visitor-settings）の appIconUrl に入れてください。画像がまだ無い場合は後回しにして次の項目へ進んでください。',
    },
    {
      key: 'links',
      label: '主催者リンク',
      status: event.links.length > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: `${event.links.length} 件`,
      hint: '来場者画面に出す主催者リンク（公式サイト・アクセス案内等、最大3件）があるか聞いてください。あればイベント設定（event-settings）の links に入れてください。',
    },
    {
      key: 'infoPdfs',
      label: '案内PDF',
      status: counts.infoPdfs > 0 ? 'done' : 'missing',
      required: false,
      via: 'console',
      detail: `${counts.infoPdfs} 件`,
      hint: '案内PDF（会場案内・注意事項等、最大5件）を載せるか聞いてください。PDFの登録は管理画面だけで行えます。管理画面への直行リンクを渡し、登録するボタンまで1手順ずつ案内してください。',
    },
    {
      key: 'chat',
      label: 'チャット設定',
      status: event.chat.enabled ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: event.chat.enabled
        ? `有効（問い合わせ ${event.chat.inquiryEnabled ? 'オン' : 'オフ'}／全体オープン ${event.chat.openEnabled ? 'オン' : 'オフ'}／出店者 ${event.chat.shopMode === 'off' ? 'オフ' : '無料'}）`
        : '無効',
      hint: 'チャット（来場者↔主催者の問い合わせ、出店者とのチャット）を使うか聞いてください。使う場合はチャット設定（chat-settings）でオンにしてください。FES の出店者チャットは無料のみです（有料モードは使えません）。AI自動返信をオンにすると、問い合わせへの自動返信もできます。',
    },
    {
      key: 'admissionQr',
      label: '入場用QRの取り込み',
      status: event.admissionQrEnabled ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: event.admissionQrEnabled ? '有効' : '無効',
      hint: '主催者側の既存システム（事前登録・チケット等）の入場用QRを来場者が取り込めるようにするか聞いてください。使う場合はイベント設定（event-settings）の admissionQrEnabled をオンにしてください。',
    },
    {
      key: 'pushScheduled',
      label: 'プッシュ予約',
      status: counts.pushScheduled + counts.pushSent > 0 ? 'done' : 'missing',
      required: false,
      via: 'ai',
      detail: `予約中 ${counts.pushScheduled} 件／送信済み ${counts.pushSent} 件`,
      hint: '最初の案内プッシュ（開場案内・見どころ等）の文面と配信時刻を聞いてください。FES には下書き保存が無いため、予約時刻（15分刻み・未来の時刻）が必須です。文面は AI が下書きを提案し、文面と時刻を確認してから予約してください。チャンネル宛てにする場合は channelId を付けてください。',
    },
    {
      key: 'status',
      label: '開催状態（公開）',
      status: event.status === 'live' ? 'done' : 'missing',
      required: true,
      via: 'ai',
      detail:
        event.status === 'live'
          ? '開催中（来場者の登録を受け付けています）'
          : '下書き（来場者の登録はまだ始まりません）',
      hint: '必須項目が揃ったら、来場者画面のプレビューを見せて、開催中（live）に切り替えるか聞いてください。状態の変更は主催者の確認が必須です（変更内容を提示して確認を取り、confirmed: true を付けてイベント設定で保存してください）。',
    },
  ];

  const requiredItems = items.filter((item) => item.required);
  const next =
    items.find((item) => item.required && item.status === 'missing') ??
    items.find((item) => item.status === 'missing') ??
    null;

  return {
    items,
    next,
    progress: {
      done: items.filter((item) => item.status === 'done').length,
      total: items.length,
      requiredDone: requiredItems.filter((item) => item.status === 'done').length,
      requiredTotal: requiredItems.length,
    },
    links: {
      visitor: `${root}/e/${encodeURIComponent(event.id)}`,
      console: `${root}/event-admin/${encodeURIComponent(event.id)}`,
    },
  };
}
