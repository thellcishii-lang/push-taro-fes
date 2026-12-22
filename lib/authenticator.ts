// lib/authenticator.ts
/**
 * Authenticator 連携（機種変更・端末故障時のデータ引き継ぎ）のサーバー側ヘルパー
 *
 * 参照元: app/api/authenticator/{status,start,confirm,recover,unlink}/route.ts
 * 本家（Push-taro本体）・初詣の lib/authenticator.ts と同じ方式・同じ
 * 検証規則で、本人キーとデータの置き場所だけ FES のモデルに合わせたもの。
 *
 * FES の本人キーは端末認証の memberId（端末 uid の SHA-256 ハッシュ）。
 * 連携ドキュメントは本家と同じ authenticator_links/{recoveryId} に置き、
 * 所有者は端末 uid（customerUid）で引き、引き継ぎの付け替えキーは
 * 確定時点の memberId を補助キーとして持つ（memberId は uid からも
 * 再導出できるため、補助キーが欠けていても uid から復元する）。
 *
 * データ:
 *   authenticator_links/{recoveryId} … 連携ドキュメント（ドキュメントID = 復旧ID）
 *     - customerUid / recoveryId / seedBase32 / status('pending'|'active')
 *     - memberId（連携確定時点の本人キー。引き継ぎ時の旧端末解決に使う）
 *     - failedAttempts / lockedUntil / lastVerifiedStep（試行制限とリプレイ防止）
 *     - createdAt / confirmedAt / updatedAt / lastRecoveredAt
 *   ※ seedBase32 は TOTP の性質上ハッシュ化できない（コード計算に原文が要る）。
 *     このコレクションは Firestore ルールでクライアント直アクセスが全面禁止され、
 *     Admin SDK 経由でしか触れない。API がシードを返すのは連携開始時の
 *     otpauth URI（QR表示用）の一度きりで、それ以外では絶対に返さない。
 *
 * 引き継ぎで「移動」するもの（旧 memberId → 新 memberId。コピーではない）:
 *   - イベントごとの members（本人確認レコード）
 *   - イベントごとの claims / redemptions（クーポンの取得・利用記録）
 *   - portalMembers（参加先の逆引き）/ portalProfiles（ポータルの表示名等）
 * 移動しないもの:
 *   - subscribers（プッシュ購読）。旧端末の FCM トークン宛てに送り続けない
 *     ため旧購読は削除し、新端末ではイベントごとに改めて登録してもらう
 *     （登録はタップ1回で、members 等は移動済みのため記録はそのまま使える）。
 *     入場用QRの保存内容は subscribers 側に載っているため、これも移動しない
 *     （新端末で取り込み直しが必要）。
 *   - 共通ポータル（push-taro.com）の旧 memberId 分のタイルは削除する
 *     （新端末での再登録時に新 memberId で登録し直される）。
 */
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { authAdmin, db, messaging } from './firebase-admin';
import { channelTopic, EVENT_SUBCOLLECTIONS, localeTopic } from './event';
import { SUPPORTED_LOCALES } from './i18n';
import { claimIdFor, memberIdForDevice } from './event-coupon';
import { subscriberTokens } from './event-register';
import { repointMemberAliases } from './member-alias';
import { removeUnifiedPortalTiles } from './portal-link';
import {
  listPortalEventIds,
  PORTAL_MEMBERS_COLLECTION,
  PORTAL_PROFILES_COLLECTION,
} from './portal';
import {
  formatRecoveryId,
  generateRecoveryId,
  generateTotpSecret,
  matchTotpStep,
  normalizeRecoveryId,
} from './totp';

export const AUTHENTICATOR_COLLECTION = 'authenticator_links';
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 30 * 60 * 1000;

export interface MemberKeys {
  /** 端末認証の uid（連携ドキュメントの所有者キー） */
  uid: string;
  /** 本人キー（端末 uid のハッシュ） */
  memberId: string;
}

export interface AuthenticatorLink {
  ref: FirebaseFirestore.DocumentReference;
  recoveryId: string;
  customerUid: string;
  status: 'pending' | 'active';
  /** 連携確定時点の本人キー（引き継ぎ時の旧端末ドキュメント解決に使う） */
  memberId: string;
}

/** Authorization の ID トークンを検証して、uid と memberId を返す（失敗時は null） */
export async function getVerifiedIdentity(
  request: Request,
): Promise<MemberKeys | null> {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  try {
    const decoded = await authAdmin.verifyIdToken(authHeader.slice('Bearer '.length));
    if (typeof decoded.uid !== 'string' || !decoded.uid) return null;
    return { uid: decoded.uid, memberId: memberIdForDevice(decoded.uid) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 時刻ユーティリティ（純粋関数）
// ---------------------------------------------------------------------------

/** Firestore Timestamp / Date / 秒フィールド等をミリ秒に揃える */
export function toMillisValue(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  const v = value as Record<string, unknown> & { toMillis?: () => number };
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return 0;
}

// ---------------------------------------------------------------------------
// 連携ドキュメントの取得・作成
// ---------------------------------------------------------------------------

async function findLinksByUid(customerUid: string): Promise<AuthenticatorLink[]> {
  const snapshot = await db
    .collection(AUTHENTICATOR_COLLECTION)
    .where('customerUid', '==', customerUid)
    .limit(10)
    .get();
  return snapshot.docs.map((doc) => {
    const data = doc.data();
    return {
      ref: doc.ref,
      recoveryId: doc.id,
      customerUid,
      status: (data.status === 'active' ? 'active' : 'pending') as 'pending' | 'active',
      memberId: typeof data.memberId === 'string' ? data.memberId : '',
    };
  });
}

/**
 * 連携の解除: その uid の連携ドキュメント（pending / active 両方）を全て削除する。
 * シードごと消えるため、解除後は復旧IDとコードによる引き継ぎはできなくなる。
 */
export async function deleteLinksByUid(customerUid: string): Promise<number> {
  const links = await findLinksByUid(customerUid);
  if (links.length === 0) return 0;
  const batch = db.batch();
  links.forEach((l) => batch.delete(l.ref));
  await batch.commit();
  return links.length;
}

export async function findActiveLinkByUid(customerUid: string): Promise<AuthenticatorLink | null> {
  const links = await findLinksByUid(customerUid);
  return links.find((l) => l.status === 'active') || null;
}

export async function findPendingLinkByUid(customerUid: string): Promise<AuthenticatorLink | null> {
  const links = await findLinksByUid(customerUid);
  return links.find((l) => l.status === 'pending') || null;
}

/**
 * 連携の準備（pending ドキュメント）を作成する。
 * 既存の pending は作り直しとして破棄する。active があれば呼び出し側で弾くこと。
 */
export async function createPendingLink(
  customerUid: string,
): Promise<{ recoveryId: string; seedBase32: string }> {
  const existing = await findLinksByUid(customerUid);
  const batch = db.batch();
  existing
    .filter((l) => l.status === 'pending')
    .forEach((l) => batch.delete(l.ref));

  let recoveryId = generateRecoveryId();
  for (let i = 0; i < 5; i++) {
    const snap = await db.collection(AUTHENTICATOR_COLLECTION).doc(recoveryId).get();
    if (!snap.exists) break;
    recoveryId = generateRecoveryId();
  }

  const seedBase32 = generateTotpSecret();
  batch.set(db.collection(AUTHENTICATOR_COLLECTION).doc(recoveryId), {
    customerUid,
    recoveryId,
    seedBase32,
    status: 'pending',
    memberId: '',
    failedAttempts: 0,
    lockedUntil: null,
    lastVerifiedStep: -1,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  await batch.commit();
  return { recoveryId, seedBase32 };
}

// ---------------------------------------------------------------------------
// コード検証（試行制限・リプレイ防止つき）
// ---------------------------------------------------------------------------

export type VerifyResult =
  | { ok: true; step: number }
  | { ok: false; reason: 'not_found' | 'locked' | 'invalid' | 'replay'; lockedUntilMs?: number };

/**
 * 連携ドキュメントに対してコード検証を1回試行する（トランザクション）。
 * - ロック中（lockedUntil が未来）は検証せず 'locked'。
 * - コードが一致しても、使用済みステップ以下なら 'replay' として失敗に数える。
 * - 失敗が MAX_FAILED_ATTEMPTS に達したら LOCK_DURATION_MS の間ロックし、
 *   カウンタはリセットする（ロック明けは再び5回まで試せる）。
 * - 成功時はカウンタとロックをリセットし、lastVerifiedStep を進める。
 * onSuccessUpdates は成功時に同じトランザクションで追加適用する更新。
 */
export async function attemptLinkVerification(
  ref: FirebaseFirestore.DocumentReference,
  code: string,
  onSuccessUpdates?: Record<string, any>,
): Promise<VerifyResult> {
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists) return { ok: false, reason: 'not_found' } as const;
    const data = snap.data()!;
    const now = Date.now();

    const lockedUntilMs = toMillisValue(data.lockedUntil);
    if (lockedUntilMs > now) {
      return { ok: false, reason: 'locked', lockedUntilMs } as const;
    }

    const step = matchTotpStep(String(data.seedBase32 || ''), code, now, 1);
    const lastUsed = typeof data.lastVerifiedStep === 'number' ? data.lastVerifiedStep : -1;

    if (step === null || step <= lastUsed) {
      const attempts = (Number(data.failedAttempts) || 0) + 1;
      const updates: Record<string, any> = { updatedAt: FieldValue.serverTimestamp() };
      if (attempts >= MAX_FAILED_ATTEMPTS) {
        updates.failedAttempts = 0;
        updates.lockedUntil = Timestamp.fromMillis(now + LOCK_DURATION_MS);
      } else {
        updates.failedAttempts = attempts;
      }
      transaction.update(ref, updates);
      return { ok: false, reason: step === null ? 'invalid' : 'replay' } as const;
    }

    transaction.update(ref, {
      failedAttempts: 0,
      lockedUntil: null,
      lastVerifiedStep: step,
      updatedAt: FieldValue.serverTimestamp(),
      ...(onSuccessUpdates || {}),
    });
    return { ok: true, step } as const;
  });
}

/** 連携の確定（pending → active）。コード検証と同一トランザクションで状態を進める */
export async function confirmLink(
  link: AuthenticatorLink,
  code: string,
  keys: { memberId: string },
): Promise<VerifyResult> {
  return attemptLinkVerification(link.ref, code, {
    status: 'active',
    confirmedAt: FieldValue.serverTimestamp(),
    memberId: keys.memberId,
  });
}

/** 引き継ぎ時のコード検証（連携ドキュメント側の状態だけを進める） */
export async function verifyRecoveryCode(
  recoveryIdRaw: string,
  code: string,
): Promise<{ result: VerifyResult; link: AuthenticatorLink | null }> {
  const recoveryId = normalizeRecoveryId(recoveryIdRaw);
  const ref = db.collection(AUTHENTICATOR_COLLECTION).doc(recoveryId);
  const snap = await ref.get();
  if (!snap.exists) return { result: { ok: false, reason: 'not_found' }, link: null };
  const data = snap.data()!;
  if (data.status !== 'active') {
    return { result: { ok: false, reason: 'not_found' }, link: null };
  }
  const link: AuthenticatorLink = {
    ref,
    recoveryId,
    customerUid: String(data.customerUid || ''),
    status: 'active',
    memberId: typeof data.memberId === 'string' ? data.memberId : '',
  };
  const result = await attemptLinkVerification(ref, code);
  return { result, link };
}

/** 引き継ぎ完了後に、連携ドキュメントの所有者を新しい端末へ付け替える */
export async function retargetLink(
  link: AuthenticatorLink,
  newKeys: MemberKeys,
): Promise<void> {
  await link.ref.update({
    customerUid: newKeys.uid,
    memberId: newKeys.memberId,
    lastRecoveredAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------
// データの付け替え
// ---------------------------------------------------------------------------

function eventRef(eventId: string) {
  return db.collection('events').doc(eventId);
}

/**
 * 引き継ぎ対象のイベント ID を集める。
 * 正は参加先の逆引き（portalMembers/{memberId}）で、登録のたびに積まれる。
 */
async function discoverTransferEventIds(oldMemberId: string): Promise<string[]> {
  return listPortalEventIds(oldMemberId);
}

type DocSnap = FirebaseFirestore.QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot;

/**
 * バッチ書き込みの蓄積（Firestore の上限 500 件/バッチを超えないよう、
 * 400 件ごとに自動でコミットする）。クーポン取得記録が多い参加者でも
 * 1イベント分を安全に付け替えられるようにするためのもの。
 */
class BatchWriter {
  private batch = db.batch();
  private pending = 0;

  private async push(apply: (batch: FirebaseFirestore.WriteBatch) => void): Promise<void> {
    apply(this.batch);
    this.pending += 1;
    if (this.pending >= 400) {
      await this.batch.commit();
      this.batch = db.batch();
      this.pending = 0;
    }
  }

  async set(
    ref: FirebaseFirestore.DocumentReference,
    data: Record<string, unknown>,
    options?: FirebaseFirestore.SetOptions,
  ): Promise<void> {
    await this.push((b) =>
      options ? b.set(ref, data, options) : b.set(ref, data),
    );
  }

  async update(
    ref: FirebaseFirestore.DocumentReference,
    data: Record<string, unknown>,
  ): Promise<void> {
    await this.push((b) => b.update(ref, data));
  }

  async delete(ref: FirebaseFirestore.DocumentReference): Promise<void> {
    await this.push((b) => b.delete(ref));
  }

  async flush(): Promise<void> {
    if (this.pending > 0) {
      await this.batch.commit();
      this.batch = db.batch();
      this.pending = 0;
    }
  }
}

/**
 * 1イベント分の本人データを旧 memberId から新 memberId へ移動する。
 * 戻り値は「このイベントに旧データがあったか」と、旧端末のプッシュ
 * トークン（トピック解除用。購読ドキュメント自体は削除する）。
 */
async function transferEventMemberData(
  eventId: string,
  oldKeys: MemberKeys,
  newKeys: MemberKeys,
): Promise<{ hadData: boolean; oldTokens: string[] }> {
  const base = eventRef(eventId);
  const membersRef = base.collection(EVENT_SUBCOLLECTIONS.members);
  const subscribersRef = base.collection(EVENT_SUBCOLLECTIONS.subscribers);
  const claimsRef = base.collection(EVENT_SUBCOLLECTIONS.claims);
  const redemptionsRef = base.collection(EVENT_SUBCOLLECTIONS.redemptions);

  const oldMemberRef = membersRef.doc(oldKeys.memberId);
  const newMemberRef = membersRef.doc(newKeys.memberId);
  const oldSubRef = subscribersRef.doc(oldKeys.memberId);

  const [
    oldMemberSnap,
    newMemberSnap,
    oldSubSnap,
    oldClaimsSnap,
    newClaimsSnap,
    oldRedemptionsSnap,
    newRedemptionsSnap,
  ] = await Promise.all([
    oldMemberRef.get(),
    newMemberRef.get(),
    oldSubRef.get(),
    claimsRef.where('memberId', '==', oldKeys.memberId).get(),
    claimsRef.where('memberId', '==', newKeys.memberId).get(),
    redemptionsRef.where('memberId', '==', oldKeys.memberId).get(),
    redemptionsRef.where('memberId', '==', newKeys.memberId).get(),
  ]);

  let hadData = false;
  const batch = new BatchWriter();

  // ── members（本人確認レコード） ──
  if (oldMemberSnap.exists) {
    hadData = true;
    const oldData = oldMemberSnap.data() ?? {};
    if (newMemberSnap.exists) {
      const newData = newMemberSnap.data() ?? {};
      const updates: Record<string, unknown> = {
        deviceUid: newKeys.uid,
        lastRegisteredAt: FieldValue.serverTimestamp(),
      };
      // 登録日時は古い方（= その人の最初の登録）を引き継ぐ
      const oldCreated = toMillisValue(oldData.createdAt);
      const newCreated = toMillisValue(newData.createdAt);
      if (oldCreated > 0 && (newCreated === 0 || oldCreated < newCreated)) {
        updates.createdAt = oldData.createdAt;
      }
      await batch.update(newMemberRef, updates);
    } else {
      // 受け皿が無い場合はキー付け替え（フォールバック）
      await batch.set(newMemberRef, {
        ...oldData,
        deviceUid: newKeys.uid,
        lastRegisteredAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.delete(oldMemberRef);
  }

  // ── subscribers（プッシュ購読）は移動しない ──
  // 旧端末の FCM トークン宛てに送り続けないため、旧購読は削除する。
  // 入場用QRの保存内容もこのドキュメントに載るため一緒に消える
  // （新端末では登録し直し＋QRの取り込み直しが必要）。
  let oldTokens: string[] = [];
  if (oldSubSnap.exists) {
    hadData = true;
    oldTokens = subscriberTokens(oldSubSnap.data());
    await batch.delete(oldSubRef);
  }

  // ── claims / redemptions（クーポンの取得・利用記録） ──
  // クーポン単位で突き合わせる。どちらかで消込済みなら消込済みが勝ち、
  // 取得日時は古い方を残す。消込記録は勝った側のものを残す。
  const oldClaims = new Map<string, DocSnap>();
  oldClaimsSnap.docs.forEach((doc) => {
    const couponId = doc.data().couponId;
    if (typeof couponId === 'string' && couponId) oldClaims.set(couponId, doc);
  });
  const newClaims = new Map<string, DocSnap>();
  newClaimsSnap.docs.forEach((doc) => {
    const couponId = doc.data().couponId;
    if (typeof couponId === 'string' && couponId) newClaims.set(couponId, doc);
  });
  const oldRedemptions = new Map<string, DocSnap>();
  oldRedemptionsSnap.docs.forEach((doc) => {
    const couponId = doc.data().couponId;
    if (typeof couponId === 'string' && couponId) oldRedemptions.set(couponId, doc);
  });
  const newRedemptions = new Map<string, DocSnap>();
  newRedemptionsSnap.docs.forEach((doc) => {
    const couponId = doc.data().couponId;
    if (typeof couponId === 'string' && couponId) newRedemptions.set(couponId, doc);
  });

  const couponIds = new Set<string>([
    ...oldClaims.keys(),
    ...oldRedemptions.keys(),
  ]);
  for (const couponId of couponIds) {
    hadData = true;
    const oldClaim = oldClaims.get(couponId);
    const newClaim = newClaims.get(couponId);
    const oldRedemption = oldRedemptions.get(couponId);
    const newRedemption = newRedemptions.get(couponId);
    const targetClaimId = claimIdFor(newKeys.memberId, couponId);
    const targetClaimRef = claimsRef.doc(targetClaimId);

    if (oldClaim) {
      const oldData = oldClaim.data() ?? {};
      const newData = newClaim?.exists ? (newClaim.data() ?? {}) : null;
      const redeemed =
        oldData.status === 'redeemed' ||
        newData?.status === 'redeemed' ||
        Boolean(oldRedemption) ||
        Boolean(newRedemption);
      const merged: Record<string, unknown> = {
        ...(newData ?? oldData),
        memberId: newKeys.memberId,
        couponId,
        status: redeemed ? 'redeemed' : 'claimed',
      };
      // 取得日時は古い方を残す
      const oldClaimed = toMillisValue(oldData.claimedAt);
      const newClaimed = toMillisValue(newData?.claimedAt);
      if (oldClaimed > 0 && (newClaimed === 0 || oldClaimed < newClaimed)) {
        merged.claimedAt = oldData.claimedAt;
      }
      if (redeemed) {
        // 消込の情報は「消込済みの側」から取る（新側が未消込なら旧側）
        const source =
          newData?.status === 'redeemed'
            ? newData
            : oldData.status === 'redeemed'
              ? oldData
              : null;
        if (source) {
          if (source.redeemedAt !== undefined) merged.redeemedAt = source.redeemedAt;
          if (source.redeemedBy !== undefined) merged.redeemedBy = source.redeemedBy;
        }
      }
      await batch.set(targetClaimRef, merged);
      if (oldClaim.ref.id !== targetClaimId) await batch.delete(oldClaim.ref);
    }

    if (oldRedemption) {
      if (!newRedemption) {
        await batch.set(redemptionsRef.doc(targetClaimId), {
          ...(oldRedemption.data() ?? {}),
          claimId: targetClaimId,
          memberId: newKeys.memberId,
        });
      }
      // 両方にある場合は新側（受け皿）を残し、旧側は消す
      await batch.delete(oldRedemption.ref);
    }
  }

  await batch.flush();
  return { hadData, oldTokens };
}

/** ポータルの参加先・プロフィールを旧 memberId から新 memberId へ移す */
async function transferPortalData(
  oldMemberId: string,
  newMemberId: string,
  eventIds: string[],
): Promise<void> {
  const batch = db.batch();

  const oldMembersRef = db.collection(PORTAL_MEMBERS_COLLECTION).doc(oldMemberId);
  const oldMembersSnap = await oldMembersRef.get();
  if (oldMembersSnap.exists) {
    if (eventIds.length > 0) {
      batch.set(
        db.collection(PORTAL_MEMBERS_COLLECTION).doc(newMemberId),
        {
          eventIds: FieldValue.arrayUnion(...eventIds),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
    }
    batch.delete(oldMembersRef);
  }

  // プロフィールは updatedAt が新しい方を残す（本家の movePortalProfile と同じ）
  const oldProfileRef = db.collection(PORTAL_PROFILES_COLLECTION).doc(oldMemberId);
  const newProfileRef = db.collection(PORTAL_PROFILES_COLLECTION).doc(newMemberId);
  const [oldProfileSnap, newProfileSnap] = await Promise.all([
    oldProfileRef.get(),
    newProfileRef.get(),
  ]);
  if (oldProfileSnap.exists) {
    if (!newProfileSnap.exists) {
      batch.set(newProfileRef, oldProfileSnap.data()!);
    } else if (
      toMillisValue(oldProfileSnap.data()?.updatedAt) >
      toMillisValue(newProfileSnap.data()?.updatedAt)
    ) {
      batch.set(newProfileRef, oldProfileSnap.data()!);
    }
    batch.delete(oldProfileRef);
  }

  await batch.commit();
}

/**
 * 旧端末のトークンを言語別トピックから外す（ベストエフォート）。
 * FES固有の配信チャンネル（チャンネル別トピック）からも外す。
 * チャンネルの選択自体は購読ドキュメントに載るため旧購読の削除で消え、
 * 新端末では登録し直しの際に改めて選んでもらう。
 */
async function unsubscribeOldTokens(
  eventId: string,
  tokens: string[],
): Promise<void> {
  if (tokens.length === 0) return;
  for (const locale of SUPPORTED_LOCALES) {
    try {
      await messaging.unsubscribeFromTopic(tokens, localeTopic(eventId, locale));
    } catch (error) {
      console.warn('[authenticator] 旧トークンのトピック解除をスキップ:', error);
    }
  }
  try {
    const snap = await eventRef(eventId).get();
    const channels = snap.data()?.channels;
    if (Array.isArray(channels)) {
      for (const channel of channels) {
        const channelId = (channel as { id?: unknown })?.id;
        if (typeof channelId !== 'string' || !channelId) continue;
        for (const locale of SUPPORTED_LOCALES) {
          try {
            await messaging.unsubscribeFromTopic(
              tokens,
              channelTopic(eventId, channelId, locale),
            );
          } catch (error) {
            console.warn('[authenticator] 旧トークンのチャンネル解除をスキップ:', error);
          }
        }
      }
    }
  } catch (error) {
    console.warn('[authenticator] チャンネル一覧の取得をスキップ:', error);
  }
}

/**
 * 旧端末の本人データを新端末へ「移動」する（コピーではない）。
 * 移動の内訳はファイル冒頭のコメント参照。旧 memberId 側のドキュメントは
 * 全て削除され、旧端末は旧データを二度と引けなくなる。
 */
export async function transferMemberData(
  oldKeys: MemberKeys,
  newKeys: MemberKeys,
): Promise<{ transferredEventIds: string[] }> {
  if (oldKeys.memberId === newKeys.memberId) {
    return { transferredEventIds: [] };
  }
  const eventIds = await discoverTransferEventIds(oldKeys.memberId);
  const transferredEventIds: string[] = [];
  const oldTokens: Array<{ eventId: string; tokens: string[] }> = [];

  for (const eventId of eventIds) {
    const { hadData, oldTokens: eventOldTokens } =
      await transferEventMemberData(eventId, oldKeys, newKeys);
    if (hadData) transferredEventIds.push(eventId);
    if (eventOldTokens.length > 0) {
      oldTokens.push({ eventId, tokens: eventOldTokens });
    }
  }

  await transferPortalData(oldKeys.memberId, newKeys.memberId, eventIds);

  // ポータル引き継ぎの別名も新しい memberId へ付け替える
  await repointMemberAliases(oldKeys.memberId, newKeys.memberId);

  // 共通ポータル（push-taro.com）の旧 memberId 分のタイルを外す
  // （ベストエフォート。新端末での再登録時に新 memberId で付き直る）。
  for (const eventId of transferredEventIds) {
    try {
      await removeUnifiedPortalTiles([oldKeys.memberId], eventId);
    } catch (error) {
      console.warn('[authenticator] 共通ポータルの旧タイル削除をスキップ:', error);
    }
  }

  // 旧トークンのトピック解除は補助処理（失敗しても引き継ぎは成立させる）
  for (const { eventId, tokens } of oldTokens) {
    await unsubscribeOldTokens(eventId, tokens);
  }

  return { transferredEventIds };
}

export { formatRecoveryId, normalizeRecoveryId };
