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
    ja: 'プロフィール（チャットのひとこと・アイコン）と自社クーポンの編集は、連携したAIに頼めます。キーを発行して、表示される接続メッセージをあなたのAIに渡してください。このキーでAIができるのは、あなたの会社の情報の編集だけです。',
    en: 'Your connected AI can edit your profile (chat comment and icon) and your coupons for you. Issue a key and give the connection message to your AI. The key only lets the AI edit your own company.',
    zh: '可以让连接的AI帮您编辑资料（聊天一句话和图标）和本公司优惠券。发行密钥后，将显示的连接消息交给您的AI。此密钥只能让AI编辑您自己公司的信息。',
    ko: '연동한 AI에게 프로필(채팅 한마디·아이콘)과 자사 쿠폰 편집을 맡길 수 있습니다. 키를 발급하고 표시되는 연결 메시지를 당신의 AI에게 전달하세요. 이 키로 AI가 할 수 있는 것은 당신의 회사 정보 편집뿐입니다.',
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
    ja: 'キーを発行する',
    en: 'Issue a key',
    zh: '发行密钥',
    ko: '키 발급하기',
  },
  aiKeyIssuedNote: {
    ja: 'この接続メッセージは今だけ表示されます。そのままコピーして、あなたのAIに渡してください。',
    en: 'This connection message is shown only now. Copy it as-is and give it to your AI.',
    zh: '此连接消息仅显示这一次。请原样复制后交给您的AI。',
    ko: '이 연결 메시지는 지금만 표시됩니다. 그대로 복사해 당신의 AI에게 전달하세요.',
  },
  aiKeyConnectionLabel: {
    ja: '接続メッセージ',
    en: 'Connection message',
    zh: '连接消息',
    ko: '연결 메시지',
  },
  aiKeyCopyAllButton: {
    ja: '文章をすべてコピー',
    en: 'Copy the whole message',
    zh: '复制全部内容',
    ko: '전체 내용 복사',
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
