// lib/member-display-name.ts
// 来場者の表示名の正本と反映。
//
// 名前の正はポータルプロフィール（portalProfiles）。チャットの
// 名前入力（オープンチャット・スレッド作成・友達追加）で名前が
// 変わったら、正本と控え（友達関係・スレッド・チャットプロフィール）
// へ書き戻し、表示側は正本を優先して解決する。これにより、どこで
// 名前を変えても友達一覧・トーク一覧・発言の名前へ反映される。
import { getChatProfileNames, setChatProfileName } from './event-chat-store';
import { refreshMemberNameSnapshots } from './member-friend-store';
import { refreshMemberThreadNames } from './member-chat-store';
import { getPortalProfileNames, setPortalProfileName } from './portal';

/**
 * 名前入力を受けたときに、正本と控えへ名前を反映する。
 * 失敗しても投稿自体は止めない（ここで握って続行する）。
 */
export async function recordMemberDisplayName(input: {
  eventId?: string;
  memberId: string;
  name: string;
}): Promise<void> {
  const name = input.name.trim();
  if (!name) return;
  try {
    await Promise.all([
      setPortalProfileName(input.memberId, name),
      input.eventId
        ? setChatProfileName(input.eventId, input.memberId, name)
        : Promise.resolve(),
      refreshMemberNameSnapshots(input.memberId, name),
      refreshMemberThreadNames(input.memberId, name),
    ]);
  } catch {
    // 名前の反映に失敗しても投稿は続行する（控えは次回に寄る）
  }
}

/**
 * 表示用の名前解決。ポータルプロフィールが正で、無ければ
 * イベントのチャットプロフィール名、それも無ければ呼び出し側の
 * 控え（投稿時点の名前）へ倒す。
 */
export async function resolveMemberDisplayNames(
  eventId: string,
  memberIds: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(memberIds.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const [portalNames, chatNames] = await Promise.all([
    getPortalProfileNames(unique),
    getChatProfileNames(eventId, unique),
  ]);
  const result = new Map<string, string>();
  for (const memberId of unique) {
    const name = portalNames.get(memberId) || chatNames.get(memberId);
    if (name) result.set(memberId, name);
  }
  return result;
}
