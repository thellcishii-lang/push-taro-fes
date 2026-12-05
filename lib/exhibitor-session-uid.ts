// lib/exhibitor-session-uid.ts
// 出店者セッション（カスタムトークン）の合成 uid の組み立てと分解。
// サーバー（lib/exhibitor-access.ts が発行し、lib/event-auth.ts が検証）と
// クライアント（消込画面が「今のセッションがどのイベントの出店者か」を
// 判定する）で形式を共有するため、サーバー専用コード（firebase-admin 等）を
// 含まない場所に置く。

/**
 * 出店者セッション（カスタムトークン）の合成 uid。
 * そのイベント配下だけを指す一時的な ID で、Auth のアカウントではない。
 */
export function exhibitorSessionUid(eventId: string, exhibitorId: string): string {
  return `exhibitor:${eventId}:${exhibitorId}`;
}

export interface ExhibitorSessionIdentity {
  eventId: string;
  exhibitorId: string;
}

/** 合成 uid を分解する。出店者セッションの uid でなければ null。 */
export function parseExhibitorSessionUid(
  uid: string | null | undefined,
): ExhibitorSessionIdentity | null {
  if (!uid) return null;
  const parts = uid.split(':');
  if (parts.length !== 3 || parts[0] !== 'exhibitor') return null;
  const eventId = parts[1];
  const exhibitorId = parts[2];
  if (!eventId || !exhibitorId) return null;
  return { eventId, exhibitorId };
}

export type ExhibitorSessionScope = 'own' | 'foreign' | 'none';

/**
 * 現在のセッションが、対象イベントの出店者セッションかどうか。
 * - own: このイベントの出店者セッション
 * - foreign: 別イベントの出店者セッション（Auth のセッション枠は
 *   オリジンに1つだけなので、別イベントでログインすると今のイベントの
 *   セッションは置き換わって消える）
 * - none: 出店者セッションではない（未ログイン・主催者の通常セッション等）
 */
export function exhibitorSessionScope(
  uid: string | null | undefined,
  eventId: string,
): ExhibitorSessionScope {
  const identity = parseExhibitorSessionUid(uid);
  if (!identity) return 'none';
  return identity.eventId === eventId ? 'own' : 'foreign';
}
