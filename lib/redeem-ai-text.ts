// lib/redeem-ai-text.ts
// 出店者画面（消込画面）のAI連携欄の固定文（ja / en / zh / ko）。
// lib/ui-text.ts の REDEEM_TEXT と同じ作法だが、F5 移植時に
// ui-text.ts への追記ではなく独立ファイルとして切り出した
// （文言の置き場所を分けるだけで、引き方は redeemText と同じ）。

import { DEFAULT_LOCALE, type Locale } from './i18n';

export const REDEEM_AI_TEXT = {
  aiKeySectionTitle: {
    ja: 'AI連携',
    en: 'Connect your AI',
    zh: '连接AI',
    ko: 'AI 연동',
  },
  aiKeySectionNote: {
    ja: 'プロフィール（チャットのひとこと・アイコン）と自社クーポンの編集は、連携したAIに頼めます。AI連携URLを発行して、表示される連携URLをあなたのAIに渡してください。このキーでAIができるのは、あなたの会社の情報の編集だけです。',
    en: 'Your connected AI can edit your profile (chat comment and icon) and your coupons for you. Issue a key and give the connection URL to your AI. The key only lets the AI edit your own company.',
    zh: '可以让连接的AI帮您编辑资料（聊天一句话和图标）和本公司优惠券。发行密钥后，将显示的连接URL交给您的AI。此密钥只能让AI编辑您自己公司的信息。',
    ko: '연동한 AI에게 프로필(채팅 한마디·아이콘)과 자사 쿠폰 편집을 맡길 수 있습니다. 키를 발급하고 표시되는 연결 URL을 당신의 AI에게 전달하세요. 이 키로 AI가 할 수 있는 것은 당신의 회사 정보 편집뿐입니다.',
  },
  aiKeyLabelLabel: {
    ja: 'キーの名前（任意）',
    en: 'Key name (optional)',
    zh: '密钥名称（可选）',
    ko: '키 이름(선택)',
  },
  aiKeyLabelPlaceholder: {
    ja: '例: 自分のClaude',
    en: 'e.g. My Claude',
    zh: '例：我的Claude',
    ko: '예: 나의 Claude',
  },
  aiKeyIssueButton: {
    ja: 'AI連携URLを発行する',
    en: 'Issue an AI connection URL',
    zh: '发行AI连接URL',
    ko: 'AI 연결 URL 발급하기',
  },
  aiKeyConnectUrlCopiedNote: {
    ja: '連携URLをコピーしました。連携するAIに渡して下さい。',
    en: 'Connection URL copied. Give it to the AI you want to connect.',
    zh: '已复制连接URL。请交给要连接的AI。',
    ko: '연결 URL을 복사했습니다. 연동할 AI에게 전달해 주세요.',
  },
  aiKeyConnectUrlLabel: {
    ja: 'AI連携URL（このURLをAIに渡すだけ）',
    en: 'AI connection URL (just give this URL to your AI)',
    zh: 'AI连接URL（只需把此URL交给AI）',
    ko: 'AI 연결 URL(이 URL을 AI에게 건네기만 하면 됩니다)',
  },
  aiKeyConnectUrlNote: {
    ja: '連携するAIにこのURLをコピーして渡して下さい。連携用URLは、最初に開いてから30分以内なら何度でも開けます。発行から24時間以内に開いて下さい。コピーしたら表示されなくなります。くれぐれも、他の人には渡さないで下さい。',
    en: 'Copy this URL and give it to the AI you want to connect. This link can be opened any number of times within 30 minutes after it is first opened. Please open it within 24 hours after it is issued. Once you copy it, it will no longer be shown. Please do not give it to anyone else.',
    zh: '请复制此URL并交给要连接的AI。此链接在首次打开后30分钟内可多次打开。请在发行后24小时内打开。复制后将不再显示。请切勿交给其他人。',
    ko: '연동할 AI에게 이 URL을 복사해 전달해 주세요. 이 링크는 처음 연 후 30분 이내에는 몇 번이든 열 수 있습니다. 발급 후 24시간 이내에 열어 주세요. 복사하면 더 이상 표시되지 않습니다. 다른 사람에게는 절대 전달하지 마세요.',
  },
  aiKeyCopyConnectUrlButton: {
    ja: '連携URLをコピー',
    en: 'Copy the connection URL',
    zh: '复制连接URL',
    ko: '연결 URL 복사',
  },
  aiKeyCopiedLabel: {
    ja: 'コピーしました',
    en: 'Copied',
    zh: '已复制',
    ko: '복사했습니다',
  },
  aiKeyListEmpty: {
    ja: '発行済みのキーはありません',
    en: 'No keys issued yet',
    zh: '尚无发行的密钥',
    ko: '발급된 키가 없습니다',
  },
  aiKeyRevokeButton: {
    ja: '失効する',
    en: 'Revoke',
    zh: '作废',
    ko: '폐기',
  },
  aiKeyRevokedLabel: {
    ja: '失効済み',
    en: 'Revoked',
    zh: '已作废',
    ko: '폐기됨',
  },
  aiKeyActiveLabel: {
    ja: '有効',
    en: 'Active',
    zh: '有效',
    ko: '유효',
  },
  aiKeyIssueFailed: {
    ja: 'キーの発行に失敗しました',
    en: 'Failed to issue the key',
    zh: '密钥发行失败',
    ko: '키 발급에 실패했습니다',
  },
  aiKeyLoadFailed: {
    ja: 'キーの読み込みに失敗しました',
    en: 'Failed to load keys',
    zh: '密钥读取失败',
    ko: '키를 불러오지 못했습니다',
  },
  aiKeyLastUsedLabel: {
    ja: '最終使用',
    en: 'Last used',
    zh: '最后使用',
    ko: '마지막 사용',
  },
  aiKeyUntitledLabel: {
    ja: '名前なしのキー',
    en: 'Untitled key',
    zh: '无名称密钥',
    ko: '이름 없는 키',
  },
} as const satisfies Record<string, Record<Locale, string>>;

export type RedeemAiTextKey = keyof typeof REDEEM_AI_TEXT;

/** AI連携欄の固定文を言語で引く。 */
export function redeemAiText(
  locale: Locale,
  key: RedeemAiTextKey,
  params?: Record<string, string>,
): string {
  const entry = REDEEM_AI_TEXT[key] as Record<Locale, string> | undefined;
  let text: string = entry?.[locale] ?? entry?.[DEFAULT_LOCALE] ?? key;
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, value);
    }
  }
  return text;
}
