// lib/event-register.ts
// Push-taro FES の来場者登録（events/{eventId} 配下への配置）。
//
// - 本人確認は端末認証のみ（SMS電話認証は無い）。匿名認証の uid
//   （端末に保持される識別子）がその人の識別キーになり、電話番号は
//   一切集めない。登録は「タップで登録」。
// - members/{memberId}: 本人確認レコード。memberId は端末 uid の
//   SHA-256 ハッシュ（'device:' 接頭辞付き）で、uid そのものを
//   ドキュメントIDにしない。方式B（keep-phones）では日次リセットでも
//   残り、イベント終了時に消去される。
// - subscribers/{memberId}: プッシュ購読（FCMトークン）。同じ人でも
//   開く場所（ホーム画面のアプリ／ポータル経由のブラウザ／入れ直した
//   アイコン）ごとに別のトークンになるため、トークンは集合で保持し、
//   後から登録した場所が前の場所の通知を止めないようにする（上限
//   MAX_SUBSCRIBER_TOKENS 件、古い順に外す）。日次リセットで消去される
//   （FES の日次リセットは製品の核のため、購読も毎日消える。消えた後は
//   許可済み端末が開いたときの自動付け直し（heal）で戻り、チャンネル
//   選択は端末側の保持から復元される）。本人が通知をオフにした場合は
//   アプリ内ポータルのミュート（lib/portal.ts）に記録し、heal で勝手に
//   戻らないようにする。
import { FieldValue } from 'firebase-admin/firestore';
import { db, messaging } from './firebase-admin';
import {
  isPortalEventMuted,
  recordPortalMembership,
  setPortalEventMuted,
} from './portal';
import { syncUnifiedPortalTile } from './portal-link';
import {
  EVENT_SUBCOLLECTIONS,
  EventConfig,
  channelTopic,
  jstDateString,
  jstTimeString,
  localeTopic,
} from './event';
import { isLocale, normalizeLocale, SUPPORTED_LOCALES, type Locale } from './i18n';
import { getEvent } from './event-store';

import { memberIdForDevice } from './event-coupon';
import { getMemberAlias } from './member-alias';

export type RegistrationRejection =
  | 'not-live'
  | 'before-period'
  | 'after-period'
  | 'cap-reached';

export type RegistrationDecision =
  | { allowed: true }
  | { allowed: false; reason: RegistrationRejection };

/**
 * 登録可否の判定（純粋関数）。
 * - 状態が live で、開催期間内（JST の今日が startDate〜endDate）のときだけ登録できる。
 * - 購読者上限は「新規登録」にだけ効く。登録済みの人の再登録（トークン更新）は
 *   上限に達していても通す（枠は既に確保されているため）。
 */
export function evaluateRegistration(
  event: Pick<EventConfig, 'status' | 'startDate' | 'endDate' | 'subscriberCap'>,
  today: string,
  subscriberCount: number,
  alreadyRegistered: boolean,
): RegistrationDecision {
  if (event.status !== 'live') return { allowed: false, reason: 'not-live' };
  if (today < event.startDate) return { allowed: false, reason: 'before-period' };
  if (today > event.endDate) return { allowed: false, reason: 'after-period' };
  if (!alreadyRegistered && subscriberCount >= event.subscriberCap) {
    return { allowed: false, reason: 'cap-reached' };
  }
  return { allowed: true };
}

const REJECTION_RESPONSES: Record<
  RegistrationRejection,
  { status: number; error: string }
> = {
  'not-live': { status: 403, error: 'このイベントは現在登録を受け付けていません' },
  'before-period': { status: 403, error: 'このイベントはまだ開催前です' },
  'after-period': { status: 403, error: 'このイベントは終了しました' },
  'cap-reached': { status: 409, error: '登録上限に達しました' },
};

export type RegisterVisitorResult =
  | { ok: true; memberId: string; pushEnabled: boolean }
  | { ok: false; status: number; error: string };

function eventRef(eventId: string) {
  return db.collection('events').doc(eventId);
}

/** 1人分として保持する FCM トークンの上限（開く場所の数ぶん） */
export const MAX_SUBSCRIBER_TOKENS = 5;

/**
 * 購読者ドキュメントから有効な FCM トークンの一覧を取り出す（純関数）。
 * 新形式の fcmTokens（配列）と旧形式の fcmToken（単一）の両方を読む。
 */
export function subscriberTokens(
  data: Record<string, unknown> | null | undefined,
): string[] {
  if (!data) return [];
  const tokens: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value && !tokens.includes(value)) {
      tokens.push(value);
    }
  };
  if (Array.isArray(data.fcmTokens)) {
    for (const value of data.fcmTokens) push(value);
  }
  push(data.fcmToken);
  return tokens;
}

/**
 * 既存トークン集合へ新しいトークンを加える（純関数）。
 * 新しいトークンは末尾（最新）へ置き、上限を超えた分は古い順に外す。
 * 外したトークンは dropped で返し、呼び出し側がトピックから解除する。
 */
export function mergeSubscriberTokens(
  existing: string[],
  incoming: string,
  cap: number = MAX_SUBSCRIBER_TOKENS,
): { tokens: string[]; dropped: string[] } {
  const tokens = existing.filter((token) => token !== incoming);
  tokens.push(incoming);
  const dropped: string[] = [];
  while (tokens.length > cap) {
    const oldest = tokens.shift();
    if (oldest) dropped.push(oldest);
  }
  return { tokens, dropped };
}

/**
 * 言語別 FCM トピックの所属を「その言語のトピックだけ」に揃え直す。
 *
 * 配信は全言語のトピックへ送られ、未翻訳の言語には日本語の文面が
 * そのまま届く。そのため1つのトークンが2つの言語トピックに残ると、
 * 同じ通知が二重に届く。解除はベストエフォートで、失敗した解除や
 * トークンの差し替えがあると所属がずれていくので、登録・言語変更の
 * たびにここで揃え直して自己修復する。
 *
 * トークンは「開く場所」ごとに別になるため、本人の全トークンを
 * 同じ扱いにする。後から登録した場所が前の場所のトークンを
 * トピックから外して通知を止めることはしない。
 *
 * - droppedTokens（上限超過で集合から外したトークン）は全言語の
 *   トピックから外す。
 * - 保持中の全トークンは、自分の言語以外のトピックから外してから、
 *   自分の言語のトピックへ登録する。
 * - 個々の解除・登録の失敗は握りつぶし（警告ログのみ）、呼び出し元の
 *   登録・言語変更自体は必ず成功させる。
 */
async function syncLocaleTopicMembership(
  eventId: string,
  tokens: string[],
  lang: Locale,
  droppedTokens: string[] = [],
): Promise<void> {
  if (droppedTokens.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      try {
        await messaging.unsubscribeFromTopic(
          droppedTokens,
          localeTopic(eventId, locale),
        );
      } catch (error) {
        console.warn('[EVENT] 外したトークンのトピック解除をスキップ:', error);
      }
    }
  }
  if (tokens.length === 0) return;
  for (const locale of SUPPORTED_LOCALES) {
    if (locale === lang) continue;
    try {
      await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
    } catch (error) {
      console.warn('[EVENT] トピック解除をスキップ:', error);
    }
  }
  try {
    await messaging.subscribeToTopic(tokens, localeTopic(eventId, lang));
  } catch (error) {
    console.warn('[EVENT] FCMトピック登録をスキップ:', error);
  }
}

/**
 * チャンネル別 FCM トピックの所属を、本人の全トークンで揃え直す。
 * 選択中のチャンネルは自分の言語のトピックだけに登録し、それ以外
 * （未選択のチャンネル・他言語のトピック）は外す。droppedTokens
 * （上限超過で集合から外したトークン）は全チャンネル・全言語から外す。
 */
export async function syncChannelTopicMembership(
  eventId: string,
  tokens: string[],
  lang: Locale,
  selectedIds: readonly string[],
  allIds: readonly string[],
  droppedTokens: string[] = [],
): Promise<void> {
  if (droppedTokens.length > 0) {
    for (const channelId of allIds) {
      for (const locale of SUPPORTED_LOCALES) {
        try {
          await messaging.unsubscribeFromTopic(
            droppedTokens,
            channelTopic(eventId, channelId, locale),
          );
        } catch (error) {
          console.warn('[FES] 外したトークンのチャンネル解除をスキップ:', error);
        }
      }
    }
  }
  if (tokens.length === 0) return;
  const selected = new Set(selectedIds);
  for (const channelId of allIds) {
    for (const locale of SUPPORTED_LOCALES) {
      const topic = channelTopic(eventId, channelId, locale);
      try {
        if (selected.has(channelId) && locale === lang) {
          await messaging.subscribeToTopic(tokens, topic);
        } else {
          await messaging.unsubscribeFromTopic(tokens, topic);
        }
      } catch (error) {
        console.warn('[FES] チャンネルトピック同期をスキップ:', error);
      }
    }
  }
}

export async function registerEventVisitor(
  eventId: string,
  input: {
    deviceUid: string;
    fcmToken: string;
    lang?: string;
    channelIds?: string[];
    now?: Date;
    /**
     * 登録のきっかけ。'heal' は許可済み端末が開いたときの自動付け直しで、
     * 本人が通知をオフにしている（ポータルミュート）場合は登録し直さない。
     * 未指定・'explicit' は本人の明示的な有効化として扱い、オフを解除する。
     */
    source?: 'heal' | 'explicit';
  },
): Promise<RegisterVisitorResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }

  const now = input.now ?? new Date();
  const today = jstDateString(now);
  // ポータル引き継ぎで別名が付いた端末は、本人の memberId で登録する
  const baseMemberId = memberIdForDevice(input.deviceUid);
  const memberId =
    (await getMemberAlias(baseMemberId).catch(() => null)) ?? baseMemberId;
  const subscribersRef = eventRef(eventId).collection(EVENT_SUBCOLLECTIONS.subscribers);
  const membersRef = eventRef(eventId).collection(EVENT_SUBCOLLECTIONS.members);
  const subscriberRef = subscribersRef.doc(memberId);
  const memberRef = membersRef.doc(memberId);

  const [subscriberSnap, memberSnap] = await Promise.all([
    subscriberRef.get(),
    memberRef.get(),
  ]);
  const alreadyRegistered = subscriberSnap.exists;

  let subscriberCount = 0;
  if (!alreadyRegistered) {
    const countSnap = await subscribersRef.count().get();
    subscriberCount = countSnap.data().count;
  }

  const decision = evaluateRegistration(event, today, subscriberCount, alreadyRegistered);
  if (!decision.allowed) {
    const response = REJECTION_RESPONSES[decision.reason];
    return { ok: false, status: response.status, error: response.error };
  }

  const previousData = alreadyRegistered ? subscriberSnap.data() : undefined;
  // チャンネル選択: 登録時に指定があればそれを、無ければ前回の選択を引き継ぐ。
  // 日次リセット後は購読者レコード自体が消えているため、端末側で保持した
  // 選択が channelIds として送られてくる（付け直し時の復元）。
  // どちらもイベントに実在するチャンネルだけに絞る。
  const validChannelIds = new Set(event.channels.map((c) => c.id));
  const requestedChannels = Array.isArray(input.channelIds)
    ? input.channelIds
    : Array.isArray(previousData?.channels)
      ? (previousData.channels as unknown[])
      : [];
  const selectedChannels = requestedChannels.filter(
    (id): id is string => typeof id === 'string' && validChannelIds.has(id),
  );

  const batch = db.batch();
  if (!memberSnap.exists) {
    batch.set(memberRef, {
      authMethod: 'device',
      deviceUid: input.deviceUid,
      createdAt: FieldValue.serverTimestamp(),
      lastRegisteredAt: FieldValue.serverTimestamp(),
    });
  } else {
    batch.update(memberRef, { lastRegisteredAt: FieldValue.serverTimestamp() });
  }
  // 言語は個人の選択を優先し、無ければイベントのデフォルト言語で登録する
  const lang = normalizeLocale(input.lang, event.defaultLocale);

  // 本人が通知をオフにしている場合、許可済み端末の自動付け直し（heal）では
  // 勝手に戻さない。本人レコードだけ揃えて、購読には触れずに返す。
  // ミュート判定に失敗したときはオフ側に倒す（fail-closed: 付け直さない）。
  // 明示的な有効化（登録バナーのタップ）ではこの分岐に入らず、オフが解除される。
  if (input.source === 'heal') {
    const portalMuted = await isPortalEventMuted(eventId, memberId).catch(
      () => true,
    );
    if (portalMuted) {
      await batch.commit();
      return { ok: true, memberId, pushEnabled: false };
    }
  }

  // トークンは開く場所ごとに別になるため、既存分へ加える形で保持する
  // （後から開いた場所が前の場所の通知を止めない）。上限を超えた古い
  // トークンは外し、トピックからも解除する。
  const { tokens, dropped } = mergeSubscriberTokens(
    subscriberTokens(previousData),
    input.fcmToken,
  );
  // merge で書く: 購読者ドキュメントには入場用QRの保存内容も載るため、
  // 上書きで消さない（再登録で入場用QRが消える問題への対応）。
  batch.set(
    subscriberRef,
    {
      memberId,
      // 旧形式の読み取り（単一トークン前提の箇所）向けに最新分も残す
      fcmToken: input.fcmToken,
      fcmTokens: tokens,
      lang,
      channels: selectedChannels,
      registeredDate: today,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  await batch.commit();

  // 明示的な有効化では、ポータルのミュート（通知オフ状態）も解除する。
  // 失敗しても登録自体は成立させる（次回の明示有効化で解除される）。
  if (input.source !== 'heal') {
    try {
      await setPortalEventMuted(memberId, eventId, false);
    } catch (error) {
      console.warn('[portal] 通知オフ状態の解除に失敗:', error);
    }
  }

  // マルチテナント（ポータル）の参加先リストへ記録する（失敗しても
  // 登録自体は成立させる）。
  try {
    await recordPortalMembership(memberId, eventId);
  } catch (error) {
    console.warn('[portal] 参加先の記録に失敗:', error);
  }

  // 共通ポータル（Push-taro ポータル）へも参加先を登録する（失敗しても
  // 登録自体は成立させる。シークレット未設定の間は静かにスキップ）。
  try {
    await syncUnifiedPortalTile(eventId, memberId, { force: true });
  } catch (error) {
    console.warn('[portal-link] 共通ポータルへの登録に失敗:', error);
  }

  // 配信は言語別 FCM トピック宛て。所属を毎回揃え直す（失敗しても
  // 登録自体は成立させる）。全トークンを対象にし、上限超過で外した
  // トークンは言語・チャンネルの両トピックから解除する。
  // heal の場合は上のミュート判定を通過済み（オフならここへ来ない）。
  // 明示有効化の場合はミュート解除済みのため、ここで再判定はしない。
  await syncLocaleTopicMembership(eventId, tokens, lang, dropped);
  if (event.channels.length > 0) {
    await syncChannelTopicMembership(
      eventId,
      tokens,
      lang,
      selectedChannels,
      event.channels.map((c) => c.id),
      dropped,
    );
  }

  return { ok: true, memberId, pushEnabled: true };
}

/**
 * 現在のリセット範囲が始まった JST 日付（純粋関数）。
 * 日次リセットは resetTime に「その日の分」として走るため、いまの時刻が
 * resetTime より前なら、現在の範囲は昨日の resetTime から始まっている。
 */
export function registrationScopeStartDate(
  event: Pick<EventConfig, 'resetTime'>,
  now: Date,
): string {
  const today = jstDateString(now);
  if (jstTimeString(now) >= event.resetTime) return today;
  // JST に夏時間はないため、24時間前の JST 日付が「昨日」で正しい
  return jstDateString(new Date(now.getTime() - 24 * 60 * 60 * 1000));
}

/**
 * 購読者レコードが「現在のリセット範囲内」の登録かどうか（純粋関数）。
 *
 * 日次リセットは購読者を全消去するため（lib/event-reset.ts の resetTargets は
 * どちらの方式でも subscribers を対象に含む）、通常はレコードの存在＝現行の
 * 登録である。ただし、リセット時刻を過ぎてから tick が消去するまでの間は
 * 前の範囲のレコードが残るため、その残存を registeredDate（登録時の JST
 * 日付）で弾く。registeredDate を持たない旧レコードは、存在をもって
 * 現行とみなす。
 */
export function isCurrentSubscriber(
  data: Record<string, unknown> | undefined,
  event: Pick<EventConfig, 'resetTime'>,
  now: Date,
): boolean {
  if (!data) return false;
  const registeredDate = data.registeredDate;
  if (typeof registeredDate !== 'string') return true;
  return registeredDate >= registrationScopeStartDate(event, now);
}

export type RegistrationStatusResult =
  | { ok: true; registered: boolean; pushEnabled: boolean; channels: string[] }
  | { ok: false; status: number; error: string };

/**
 * 来場者本人が現在のリセット範囲で登録済みかどうか。
 * 来場者ページが、登録済みの端末に登録フローを出し直さないために使う。
 *
 * registered の意味は従来どおり「現在のリセット範囲の購読者レコードが
 * あるか」（日次リセット後は false）。pushEnabled は本人の実際の購読
 * （トークンがあり、通知オフでない）の有無で、画面は現在の開き方では
 * なくこちらで「通知が有効か」を表示する。channels は現在のチャンネル
 * 選択（未登録・リセット後は空。リセット後の復元は端末側の保持で行う）。
 * ミュート判定に失敗したときはオフ側に倒す（fail-closed）。
 */
export async function getVisitorRegistrationStatus(
  eventId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<RegistrationStatusResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId)
    .get();
  const data = snap.exists ? snap.data() : undefined;
  const registered = snap.exists && isCurrentSubscriber(data, event, now);
  const channels = Array.isArray(data?.channels)
    ? (data.channels as unknown[]).filter(
        (id): id is string =>
          typeof id === 'string' && event.channels.some((c) => c.id === id),
      )
    : [];
  let pushEnabled = false;
  if (registered && subscriberTokens(data).length > 0) {
    const portalMuted = await isPortalEventMuted(eventId, memberId).catch(
      () => true,
    );
    pushEnabled = !portalMuted;
  }
  return { ok: true, registered, pushEnabled, channels };
}

export type UpdateLanguageResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * 登録済み購読者の言語を変更する（来場者画面の言語切替から呼ぶ）。
 * 購読者レコードの lang と、言語別 FCM トピックの付け替えを一緒に行う。
 */
export async function updateSubscriberLanguage(
  eventId: string,
  memberId: string,
  lang: Locale,
): Promise<UpdateLanguageResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const ref = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: '登録が見つかりません' };
  }
  const data = snap.data() ?? {};
  const previous = normalizeLocale(data.lang, event.defaultLocale);
  if (previous === lang) return { ok: true };

  await ref.update({ lang, updatedAt: FieldValue.serverTimestamp() });

  const tokens = subscriberTokens(data);
  // ミュート判定に失敗したときはオフ側に倒す（fail-closed: 付け直さない）
  const portalMuted =
    tokens.length > 0
      ? await isPortalEventMuted(eventId, memberId).catch(() => true)
      : false;
  if (tokens.length > 0 && !portalMuted) {
    // 旧言語だけでなく、自分の言語以外の全トピックから外して揃え直す
    // （過去に解除が失敗して残っていても、ここで修復される）。
    await syncLocaleTopicMembership(eventId, tokens, lang);
    // チャンネルのトピックも言語ごとに分かれているため、付け替える
    if (event.channels.length > 0) {
      const stored = Array.isArray(data.channels) ? (data.channels as unknown[]) : [];
      const selected = stored.filter(
        (id): id is string =>
          typeof id === 'string' && event.channels.some((c) => c.id === id),
      );
      await syncChannelTopicMembership(
        eventId,
        tokens,
        lang,
        selected,
        event.channels.map((c) => c.id),
      );
    }
  }
  return { ok: true };
}

export type UpdateChannelsResult =
  | { ok: true; channels: string[] }
  | { ok: false; status: number; error: string };

/**
 * 登録済み購読者のチャンネル選択を変更する（来場者画面の配信設定から呼ぶ）。
 * 購読者レコードの channels と、チャンネル別 FCM トピックの付け替えを一緒に行う。
 */
export async function updateSubscriberChannels(
  eventId: string,
  memberId: string,
  channelIds: string[],
): Promise<UpdateChannelsResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const ref = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await ref.get();
  if (!snap.exists) {
    return { ok: false, status: 404, error: '登録が見つかりません' };
  }
  const data = snap.data() ?? {};
  const validIds = new Set(event.channels.map((c) => c.id));
  const selected = channelIds.filter((id) => validIds.has(id));
  await ref.update({
    channels: selected,
    updatedAt: FieldValue.serverTimestamp(),
  });
  const tokens = subscriberTokens(data);
  // ミュート判定に失敗したときはオフ側に倒す（fail-closed: 付け直さない）
  const portalMuted =
    tokens.length > 0
      ? await isPortalEventMuted(eventId, memberId).catch(() => true)
      : false;
  if (tokens.length > 0 && !portalMuted && event.channels.length > 0) {
    const lang = normalizeLocale(data.lang, event.defaultLocale);
    await syncChannelTopicMembership(
      eventId,
      tokens,
      lang,
      selected,
      event.channels.map((c) => c.id),
    );
  }
  return { ok: true, channels: selected };
}

export type DisablePushResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * 本人が通知をオフにする。全トークンを言語別・チャンネル別の FCM
 * トピックから外し、トークンを空にする。オフ状態はアプリ内ポータルの
 * ミュート（lib/portal.ts）に記録する（日次リセットで購読者レコードが
 * 消えても残り、許可済み端末の自動付け直し（heal）で勝手に戻らない
 * ため）。購読者ドキュメント自体は残す（入場用QRの保存内容と
 * チャンネル選択を消さない）。再度オンにする場合は、登録バナーの
 * 明示的な有効化でミュートが解除され、その端末のトークンが登録される。
 * トピック解除の失敗は握りつぶし（警告ログのみ）、オフ自体は成立させる。
 */
export async function disableEventPush(
  eventId: string,
  memberId: string,
): Promise<DisablePushResult> {
  const event = await getEvent(eventId);
  if (!event) {
    return { ok: false, status: 404, error: 'イベントが見つかりません' };
  }
  const ref = eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId);
  const snap = await ref.get();
  const tokens = snap.exists ? subscriberTokens(snap.data()) : [];

  // 先にオフ状態を記録する（記録できない場合はオフを成立させない。
  // 記録なしでトークンだけ消すと、次の付け直しで勝手に戻ってしまう）。
  try {
    await setPortalEventMuted(memberId, eventId, true);
  } catch (error) {
    console.warn('[portal] 通知オフ状態の記録に失敗:', error);
    return { ok: false, status: 500, error: '通知をオフにできませんでした' };
  }

  if (tokens.length > 0) {
    for (const locale of SUPPORTED_LOCALES) {
      try {
        await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
      } catch (error) {
        console.warn('[EVENT] 通知オフのトピック解除をスキップ:', error);
      }
    }
    for (const channel of event.channels) {
      for (const locale of SUPPORTED_LOCALES) {
        try {
          await messaging.unsubscribeFromTopic(
            tokens,
            channelTopic(eventId, channel.id, locale),
          );
        } catch (error) {
          console.warn('[FES] 通知オフのチャンネル解除をスキップ:', error);
        }
      }
    }
  }

  if (snap.exists) {
    await ref.update({
      fcmTokens: [],
      fcmToken: '',
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  return { ok: true };
}

/** 購読者のチャンネル選択を読む（未登録・未選択は空配列）。 */
export async function getSubscriberChannels(
  eventId: string,
  memberId: string,
): Promise<string[]> {
  const snap = await eventRef(eventId)
    .collection(EVENT_SUBCOLLECTIONS.subscribers)
    .doc(memberId)
    .get();
  if (!snap.exists) return [];
  const stored = snap.data()?.channels;
  return Array.isArray(stored)
    ? stored.filter((id): id is string => typeof id === 'string')
    : [];
}
