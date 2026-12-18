// lib/exhibitor-ai-log.ts
// 出店者の自分専用AIが行った変更の記録（初詣ベース移植 E3）。
//
// 初詣では自分専用キーの変更も主催者の aiEditLogs に記録され、
// 主催者が管理画面で見られる。FES にはまだ AI編集の履歴基盤が
// 無い（E5 で入る想定）ため、E3 では自分専用キー専用の台帳
// events/{eventId}/exhibitorAiLogs に記録する。E5 で主催者の
// 履歴画面が入る際に、この台帳をそのまま表示対象にできる形にする。
// 記録の失敗で本処理を止めない（呼び出し側は await するが、ここで
// 例外を握りつぶしてログだけ残す）。
import { FieldValue } from 'firebase-admin/firestore';
import { db } from './firebase-admin';

export const EXHIBITOR_AI_LOGS_COLLECTION = 'exhibitorAiLogs';

export interface ExhibitorAiLogEntry {
  keyId: string;
  keyLabel: string;
  exhibitorId: string;
  action: 'create' | 'update' | 'delete' | 'upload';
  target: string;
  summary: string;
}

export async function recordExhibitorAiLog(
  eventId: string,
  entry: ExhibitorAiLogEntry,
): Promise<void> {
  try {
    await db
      .collection('events')
      .doc(eventId)
      .collection(EXHIBITOR_AI_LOGS_COLLECTION)
      .add({ ...entry, createdAt: FieldValue.serverTimestamp() });
  } catch (error) {
    console.error('[exhibitor-ai-log] 記録に失敗:', error);
  }
}
