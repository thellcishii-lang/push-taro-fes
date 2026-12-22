// lib/event-reset.ts
// イベントの日次リセットと終了処理（登録情報消去）の実行処理。
//
// 干渉させないためのポイント:
// - 削除対象は events/{eventId} 配下のサブコレクションだけ。他イベントには一切触れない。
// - 削除は小さなバッチで刻み、1回の実行には上限（予算）を設ける。
//   予算を使い切ったら途中でも戻り、次の tick で「残り」から自然に再開される
//   （消えたドキュメントは二度と対象にならないため、状態を持たなくても再開可能で冪等）。
// - 完了の記録（lastResetDate / finalizedAt）は、全対象が空になってからだけ付ける。
// - 購読者を消すときは、先にその端末トークンを言語別 FCM トピックから外す。
//   トピック購読は Firestore の外（FCM 側）にあるため、ドキュメントを消すだけでは
//   配信の宛先が残り、日次リセット後もプッシュが届き続けてしまう。
import { db, messaging } from './firebase-admin';
import {
  EVENT_SUBCOLLECTIONS,
  EventConfig,
  EventResetMode,
  EventSubcollection,
  channelTopic,
  jstDateString,
  localeTopic,
} from './event';
import { normalizeLocale, SUPPORTED_LOCALES, type Locale } from './i18n';
import { subscriberTokens } from './event-register';
import { updateEvent } from './event-store';
import { removeUnifiedPortalTiles } from './portal-link';
import {
  buildAndPersistFinalReport,
  ensureReportBackup,
  snapshotDailyStats,
} from './event-report';
import { trySendFinalReportEmail } from './event-report-send';
import {
  CHAT_PROFILES_COLLECTION,
  CHAT_RATE_LIMITS_COLLECTION,
  CHAT_THREADS_COLLECTION,
  OPEN_CHAT_MESSAGES_COLLECTION,
} from './event-chat';
import { archivePortalLinkedEventChats } from './portal-chat-archive';
import {
  AI_CHAT_KEYS_COLLECTION,
  AI_CHAT_RATE_LIMITS_COLLECTION,
} from './chat-ai-key';

export { EVENT_SUBCOLLECTIONS };
export type { EventSubcollection };

const ALL_SUBCOLLECTIONS: EventSubcollection[] = [
  EVENT_SUBCOLLECTIONS.subscribers,
  EVENT_SUBCOLLECTIONS.members,
  EVENT_SUBCOLLECTIONS.claims,
  EVENT_SUBCOLLECTIONS.redemptions,
];

/** リセット種別ごとに消すサブコレクションを決める（純粋関数・テスト対象） */
export function resetTargets(
  mode: EventResetMode,
  kind: 'daily' | 'finalize',
): EventSubcollection[] {
  if (kind === 'finalize') return [...ALL_SUBCOLLECTIONS, EVENT_SUBCOLLECTIONS.timetable];
  // 日次リセット
  if (mode === 'full-daily') return [...ALL_SUBCOLLECTIONS];
  // keep-phones: 端末情報と取得・消込記録は期間中保持し、購読だけ毎日リセット
  return [EVENT_SUBCOLLECTIONS.subscribers];
}

/** Firestore のバッチ上限（500）に対する安全側のチャンクサイズ。push-job.ts と同じ値。 */
const DELETE_CHUNK_SIZE = 450;

/** 1回の実行で消すドキュメント数の上限。超えた分は次の tick で続きを消す。 */
export const DEFAULT_DELETE_BUDGET = 20_000;

interface DrainResult {
  deleted: number;
  /** 予算を使い切り、まだ残っている可能性がある場合は true */
  exhausted: boolean;
}

/**
 * コレクションを先頭からチャンク削除する。
 * 削除済みのドキュメントは再び現れないため、途中終了しても次回は続きから進む。
 */
async function drainCollection(
  collectionRef: FirebaseFirestore.CollectionReference,
  budget: number,
): Promise<DrainResult> {
  let deleted = 0;
  while (deleted < budget) {
    const limit = Math.min(DELETE_CHUNK_SIZE, budget - deleted);
    const snap = await collectionRef.limit(limit).get();
    if (snap.empty) return { deleted, exhausted: false };
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < limit) return { deleted, exhausted: false };
  }
  return { deleted, exhausted: true };
}

/**
 * チャットのスレッドを配下の発言ごとチャンク削除する。
 * スレッドドキュメントの削除だけでは messages サブコレクションが
 * 残るため、recursiveDelete で配下ごと消す（無い環境ではドキュメント
 * 削除に倒す）。件数はスレッド数で数える。
 */
async function drainChatThreads(
  eventId: string,
  budget: number,
): Promise<DrainResult> {
  const ref = db
    .collection('events')
    .doc(eventId)
    .collection(CHAT_THREADS_COLLECTION);
  let deleted = 0;
  while (deleted < budget) {
    const limit = Math.min(DELETE_CHUNK_SIZE, budget - deleted);
    const snap = await ref.limit(limit).get();
    if (snap.empty) return { deleted, exhausted: false };
    const recursiveDelete = (
      db as unknown as {
        recursiveDelete?: (
          ref: FirebaseFirestore.DocumentReference,
        ) => Promise<void>;
      }
    ).recursiveDelete;
    for (const doc of snap.docs) {
      if (recursiveDelete) {
        await recursiveDelete(doc.ref);
      } else {
        await doc.ref.delete();
      }
    }
    deleted += snap.size;
    if (snap.size < limit) return { deleted, exhausted: false };
  }
  return { deleted, exhausted: true };
}

/**
 * 購読者ドキュメント群から、言語別トピック解除用のトークンを組み立てる（純関数）。
 * トークンを持たないドキュメントは対象外。言語は保存時に正規化されている前提で、
 * 念のため normalizeLocale で寄せる。
 */
export function groupSubscriberTokensByLocale(
  docs: Array<Record<string, unknown>>,
): Map<Locale, string[]> {
  const byLocale = new Map<Locale, string[]>();
  for (const data of docs) {
    // 開く場所ごとの複数トークンをすべて対象にする（旧形式の単一分も含む）
    const tokens = subscriberTokens(data);
    if (tokens.length === 0) continue;
    const locale = normalizeLocale(data.lang);
    const list = byLocale.get(locale) ?? [];
    list.push(...tokens);
    byLocale.set(locale, list);
  }
  return byLocale;
}

/**
 * 購読者ドキュメント群から、チャンネル別トピック解除用のトークンを
 * 組み立てる（純関数）。キーはチャンネル別トピック名、値はその
 * トピックから外すトークンの一覧。
 *
 * 解除対象は「イベントの全チャンネル × 全言語」のトピック。購読者の
 * 選択（channels）だけに絞らないのは、過去に解除が失敗して残った
 * 所属も一緒に掃除するため（所属が残ると、リセット後もチャンネル
 * 配信が届き続けてしまう）。
 */
export function groupSubscriberTokensByChannelTopic(
  docs: Array<Record<string, unknown>>,
  eventId: string,
  channelIds: readonly string[],
): Map<string, string[]> {
  const byTopic = new Map<string, string[]>();
  if (channelIds.length === 0) return byTopic;
  const tokens: string[] = [];
  for (const data of docs) {
    tokens.push(...subscriberTokens(data));
  }
  if (tokens.length === 0) return byTopic;
  for (const channelId of channelIds) {
    for (const locale of SUPPORTED_LOCALES) {
      byTopic.set(channelTopic(eventId, channelId, locale), tokens);
    }
  }
  return byTopic;
}

/**
 * 購読者コレクション専用のチャンク削除。
 * チャンクごとに「トピック解除 → ドキュメント削除」の順で処理する
 * （削除が先だとトークンを失い、二度と解除できなくなる）。
 * トピック解除はベストエフォート: 失敗しても削除は進める
 * （リセットが止まる方が困る。失敗はログに残す）。
 */
async function drainSubscribers(
  collectionRef: FirebaseFirestore.CollectionReference,
  eventId: string,
  channelIds: readonly string[],
  budget: number,
): Promise<DrainResult> {
  let deleted = 0;
  while (deleted < budget) {
    const limit = Math.min(DELETE_CHUNK_SIZE, budget - deleted);
    const snap = await collectionRef.limit(limit).get();
    if (snap.empty) return { deleted, exhausted: false };
    const docs = snap.docs.map(
      (doc) => doc.data() as Record<string, unknown>,
    );
    const byLocale = groupSubscriberTokensByLocale(docs);
    for (const [locale, tokens] of byLocale) {
      try {
        await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
      } catch (error) {
        console.warn('[EVENT] FCMトピック解除をスキップ:', error);
      }
    }
    // チャンネル別トピックからも外す（言語トピックだけ外すと、
    // リセット後もチャンネル配信が届き続けてしまうため）。
    const byChannelTopic = groupSubscriberTokensByChannelTopic(
      docs,
      eventId,
      channelIds,
    );
    for (const [topic, tokens] of byChannelTopic) {
      try {
        await messaging.unsubscribeFromTopic(tokens, topic);
      } catch (error) {
        console.warn('[FES] チャンネルトピック解除をスキップ:', error);
      }
    }
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < limit) return { deleted, exhausted: false };
  }
  return { deleted, exhausted: true };
}

export interface EventResetResult {
  eventId: string;
  kind: 'daily' | 'finalize';
  /** 全対象を消し終えたかどうか。false の場合は次の tick で継続される */
  completed: boolean;
  deletedByCollection: Partial<Record<EventSubcollection, number>>;
  /** 消したチャット件数（スレッド＋オープンチャット発言＋プロフィール等）。 */
  deletedChatCount?: number;
  /**
   * 終了処理で消さずにポータルへ残した問い合わせチャット数
   * （終了処理のときだけ。詳細は lib/portal-chat-archive.ts）。
   */
  archivedChatCount?: number;
}

/**
 * 終了処理専用の members チャンク削除。ドキュメントを消した分だけ、
 * 共通ポータル（Push-taro ポータル）側のタイルも消すよう remove を送る
 * （ベストエフォート: 失敗しても削除は進める。シークレット未設定の間は
 * removeUnifiedPortalTiles が何もしない）。
 * 日次リセットでは使わない（イベントが続く間はタイルを残し、再登録や
 * バッジ同期で最新に合わせる）。
 */
async function drainMembersForFinalize(
  collectionRef: FirebaseFirestore.CollectionReference,
  eventId: string,
  budget: number,
): Promise<DrainResult> {
  let deleted = 0;
  while (deleted < budget) {
    const limit = Math.min(DELETE_CHUNK_SIZE, budget - deleted);
    const snap = await collectionRef.limit(limit).get();
    if (snap.empty) return { deleted, exhausted: false };
    const memberIds = snap.docs.map((doc) => doc.id);
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snap.size;
    await removeUnifiedPortalTiles(memberIds, eventId);
    if (snap.size < limit) return { deleted, exhausted: false };
  }
  return { deleted, exhausted: true };
}

async function executeClear(
  event: EventConfig,
  kind: 'daily' | 'finalize',
  budget: number,
): Promise<EventResetResult> {
  const targets = resetTargets(event.resetMode, kind);
  const deletedByCollection: EventResetResult['deletedByCollection'] = {};
  let remainingBudget = budget;
  let completed = true;

  for (const name of targets) {
    if (remainingBudget <= 0) {
      completed = false;
      break;
    }
    const ref = db
      .collection('events')
      .doc(event.id)
      .collection(name);
    const result =
      name === EVENT_SUBCOLLECTIONS.subscribers
        ? await drainSubscribers(
            ref,
            event.id,
            (event.channels ?? []).map((c) => c.id),
            remainingBudget,
          )
        : kind === 'finalize' && name === EVENT_SUBCOLLECTIONS.members
          ? await drainMembersForFinalize(ref, event.id, remainingBudget)
          : await drainCollection(ref, remainingBudget);
    deletedByCollection[name] = result.deleted;
    remainingBudget -= result.deleted;
    if (result.exhausted) completed = false;
  }

  // チャット（スレッド＋配下の発言、オープンチャットの発言、
  // プロフィール、投稿レート制限）は来場者の端末キーに紐づく
  // データなので、端末情報を消すタイミング（終了処理と full-daily の
  // 日次リセット）で一緒に消す。keep-phones では端末情報が残るため
  // 会話も残す（memberId は端末 uid のハッシュで、再登録しても
  // 同じ会話に戻れる）。
  // ただし終了処理では、消す前にポータル連携済みの本人の問い合わせ
  // チャットだけは消さずに保持する（チャットはポータルに残す決定。
  // lib/portal-chat-archive.ts）。保持が終わっていない間はスレッドを
  // 消し始めない（消してからでは保持できないため）。日次リセットは
  // 従来どおり保持しない（対象はイベント終了時のみ）。
  // チャット用 AI キーは終了処理のときだけ消す（日次では残す）。
  // お客さん同士のチャットと友達関係（memberChatThreads /
  // memberFriendships 等）はポータル側のトップレベルデータで、
  // イベントの日次リセット・終了処理の対象外（EVENT と同じ）。
  // ポータル引き継ぎの別名（memberUidAliases）も同じトップレベルで、
  // 日次消去では消えない（端末キーの結び付けが日をまたいで要るため）。
  let deletedChatCount = 0;
  let archivedChatCount = 0;
  const shouldWipeChat =
    kind === 'finalize' || event.resetMode === 'full-daily';
  if (shouldWipeChat) {
    let archiveSettled = true;
    if (kind === 'finalize') {
      if (remainingBudget <= 0) {
        completed = false;
        archiveSettled = false;
      } else {
        const archiveResult = await archivePortalLinkedEventChats(
          event,
          remainingBudget,
        );
        archivedChatCount = archiveResult.archived;
        remainingBudget -= archiveResult.archived;
        if (archiveResult.exhausted) {
          completed = false;
          archiveSettled = false;
        }
      }
    }
    if (archiveSettled) {
      const chatCollections = [
        OPEN_CHAT_MESSAGES_COLLECTION,
        CHAT_PROFILES_COLLECTION,
        CHAT_RATE_LIMITS_COLLECTION,
        ...(kind === 'finalize'
          ? [AI_CHAT_KEYS_COLLECTION, AI_CHAT_RATE_LIMITS_COLLECTION]
          : []),
      ];
      if (remainingBudget <= 0) {
        completed = false;
      } else {
        const threadsResult = await drainChatThreads(
          event.id,
          remainingBudget,
        );
        deletedChatCount += threadsResult.deleted;
        remainingBudget -= threadsResult.deleted;
        if (threadsResult.exhausted) completed = false;
      }
      for (const name of chatCollections) {
        if (remainingBudget <= 0) {
          completed = false;
          break;
        }
        const ref = db.collection('events').doc(event.id).collection(name);
        const result = await drainCollection(ref, remainingBudget);
        deletedChatCount += result.deleted;
        remainingBudget -= result.deleted;
        if (result.exhausted) completed = false;
      }
    }
  }

  return {
    eventId: event.id,
    kind,
    completed,
    deletedByCollection,
    deletedChatCount,
    archivedChatCount,
  };
}

/**
 * 日次リセットを実行する。
 *
 * 消す前に必ず、その時点の件数を日次スナップショットとして保存する。
 * スナップショットに失敗したら例外となり、削除は一切実行されない
 * （呼び出し側が記録し、次の tick で再試行する。消去より保全を優先）。
 * 完了した場合のみ lastResetDate を今日に進める
 * （未完了なら isResetDue が true のまま残り、次の tick で継続される）。
 */
export async function executeEventReset(
  event: EventConfig,
  now: Date,
  budget: number = DEFAULT_DELETE_BUDGET,
): Promise<EventResetResult> {
  await snapshotDailyStats(event, now);
  const result = await executeClear(event, 'daily', budget);
  if (result.completed) {
    await updateEvent(event.id, { lastResetDate: jstDateString(now) });
  }
  return result;
}

/**
 * 終了処理を実行する。順序は厳密に「集計 → 保存 → バックアップ → 送信 → 削除」:
 * 1. 最終レポートを集計して event_reports に保存する。失敗したら例外となり削除しない。
 * 2. 運営用バックアップを削除対象の外に取る（保持日数はイベント＝契約ごとに設定、既定30日）。
 *    失敗したら例外となり削除しない。バックアップは期限を過ぎたら tick が自動消去する。
 * 3. レポートのメール送信を試みる。失敗してもレポートとバックアップは保存済みなので、
 *    tick の再送スイープと管理画面からの再送で何度でも送り直せる（削除はブロックしない）。
 * 4. 対象をすべて削除する。消し終えた場合のみ finalizedAt と status='ended' を記録する。
 * （リセットより優先して呼ばれる前提）
 */
export async function executeEventFinalization(
  event: EventConfig,
  now: Date,
  budget: number = DEFAULT_DELETE_BUDGET,
): Promise<EventResetResult> {
  const report = await buildAndPersistFinalReport(event, now);
  await ensureReportBackup(report, event.backupRetentionDays, now);
  await trySendFinalReportEmail(report);

  const result = await executeClear(event, 'finalize', budget);
  if (result.completed) {
    await updateEvent(event.id, {
      status: 'ended',
      finalizedAt: now.toISOString(),
    });
  }
  return result;
}
