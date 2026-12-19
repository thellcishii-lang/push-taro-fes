// lib/portal-authenticator-client.ts
/**
 * 共通ポータルの Authenticator 連携クライアント（サーバー専用。
 * クライアントコンポーネントから import しないこと）。
 *
 * 石井さんの設計: 連携は共通ポータルで1回だけ行い、ポータルに入っている
 * 全製品が自動で対象になる。製品側は本家（push-taro.com）の
 * サーバー間 API へ問い合わせて、ポータル連携の対象かどうかと、
 * 機種変更時の引き継ぎ可否を判定する。
 *
 * 契約（本家側）:
 * - POST https://push-taro.com/api/portal/authenticator/coverage
 *   ヘッダー x-portal-secret に共有シークレット（環境変数
 *   PORTAL_LINK_SECRET）。body { product, identityKey } →
 *   { success:true, portalLinked, authenticatorLinked, recoveryId }
 * - POST https://push-taro.com/api/portal/authenticator/verify-recovery
 *   同じ認証。body { product, recoveryId, code, newIdentityKey } →
 *   { success:true, identityKey, rebound }。
 *   失敗は { success:false, error }（400 は汎用エラー、429 は試行ロック）。
 *
 * 本人キー（identityKey）はこのアプリの memberId（端末 uid の
 * SHA-256 ハッシュ）だけを送る。uid そのものや電話番号などの
 * 個人情報は絶対に送らない（本家側がハッシュしか持たない前提を守るため）。
 *
 * シークレット未設定・通信失敗・本家エラー応答では例外にせず、
 * 「ポータル連携なし」として扱う（fail-soft）。製品単体の連携
 * （lib/authenticator.ts）は従来どおり動き、ポータル側が止まっても
 * 連携画面や引き継ぎが壊れないようにする。
 */
import { portalLinkSecret } from './portal-link';
import {
  UNIFIED_PORTAL_ORIGIN,
  UNIFIED_PORTAL_PRODUCT,
} from './portal-link-shared';

/** 本家の製品一覧（PORTAL_PRODUCTS）における FES の製品 ID */
export const PORTAL_AUTHENTICATOR_PRODUCT = UNIFIED_PORTAL_PRODUCT;

export const PORTAL_COVERAGE_API_URL = `${UNIFIED_PORTAL_ORIGIN}/api/portal/authenticator/coverage`;
export const PORTAL_VERIFY_RECOVERY_API_URL = `${UNIFIED_PORTAL_ORIGIN}/api/portal/authenticator/verify-recovery`;

const PORTAL_AUTH_TIMEOUT_MS = 5_000;

export interface PortalCoverage {
  /** 本人キーが共通ポータルへ紐付いているか */
  portalLinked: boolean;
  /** ポータルの Authenticator 連携が有効か（＝この製品も自動で対象） */
  authenticatorLinked: boolean;
  /** 有効な連携の復旧ID（表示用。無ければ null） */
  recoveryId: string | null;
}

export type PortalRecoveryVerifyResult =
  | {
      ok: true;
      /** その製品に紐付いていた旧本人キー（紐付けが無ければ null） */
      identityKey: string | null;
      /** 本家側で newIdentityKey へ付け替えたか */
      rebound: boolean;
    }
  | { ok: false; reason: 'locked' | 'invalid' | 'unavailable' };

type FetchFn = (
  url: string,
  init: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface PortalAuthenticatorClientOptions {
  /** 共有シークレット（未指定なら環境変数 PORTAL_LINK_SECRET。null なら無効） */
  secret?: string | null;
  fetchFn?: FetchFn;
}

/** ポータルの連携でこの製品も守られているか（表示・判定用の純粋関数）。 */
export function isPortalCovered(coverage: PortalCoverage | null): boolean {
  return !!coverage && coverage.portalLinked && coverage.authenticatorLinked;
}

/** coverage のリクエストボディ（純粋関数）。本人キーは memberId のみ。 */
export function buildPortalCoverageBody(
  memberId: string,
): Record<string, unknown> {
  return { product: PORTAL_AUTHENTICATOR_PRODUCT, identityKey: memberId };
}

/** verify-recovery のリクエストボディ（純粋関数）。 */
export function buildPortalRecoveryBody(
  recoveryId: string,
  code: string,
  newMemberId: string,
): Record<string, unknown> {
  return {
    product: PORTAL_AUTHENTICATOR_PRODUCT,
    recoveryId,
    code,
    newIdentityKey: newMemberId,
  };
}

/**
 * coverage の応答を解釈する（純粋関数）。形が崩れていたら null
 * （＝「ポータル連携なし」として扱う）。
 */
export function parsePortalCoverageResponse(
  value: unknown,
): PortalCoverage | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.success !== true) return null;
  if (typeof v.portalLinked !== 'boolean') return null;
  if (typeof v.authenticatorLinked !== 'boolean') return null;
  let recoveryId: string | null = null;
  if (typeof v.recoveryId === 'string') {
    recoveryId = v.recoveryId.trim() ? v.recoveryId.trim() : null;
  } else if (v.recoveryId !== null && v.recoveryId !== undefined) {
    return null;
  }
  return {
    portalLinked: v.portalLinked,
    authenticatorLinked: v.authenticatorLinked,
    recoveryId,
  };
}

/**
 * verify-recovery の応答を解釈する（純粋関数）。
 * - 429 は試行ロック（'locked'）。本家のレート制限も 429 で返るため、
 *   呼び出し側は同じく「しばらく待ってください」として扱う。
 * - success:true なら旧本人キーと付け替え結果を返す。
 * - success:false の 400 は汎用失敗（'invalid'。復旧IDが無いのか
 *   コードが違うのかは区別しない）。
 * - それ以外（5xx・形崩れ）は 'unavailable'（本家側の問題として汎用扱い）。
 */
export function parsePortalRecoveryResponse(
  status: number,
  value: unknown,
): PortalRecoveryVerifyResult {
  if (status === 429) return { ok: false, reason: 'locked' };
  if (!value || typeof value !== 'object') {
    return { ok: false, reason: 'unavailable' };
  }
  const v = value as Record<string, unknown>;
  if (v.success === true) {
    let identityKey: string | null = null;
    if (typeof v.identityKey === 'string') {
      identityKey = v.identityKey.trim() ? v.identityKey.trim() : null;
    } else if (v.identityKey !== null && v.identityKey !== undefined) {
      return { ok: false, reason: 'unavailable' };
    }
    return { ok: true, identityKey, rebound: v.rebound === true };
  }
  if (v.success === false && status >= 400 && status < 500) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: false, reason: 'unavailable' };
}

function resolveSecret(
  options?: PortalAuthenticatorClientOptions,
): string | null {
  if (options?.secret !== undefined) {
    const value = options.secret?.trim();
    return value ? value : null;
  }
  const value = portalLinkSecret().trim();
  return value ? value : null;
}

async function postPortalAuthenticator(
  url: string,
  body: Record<string, unknown>,
  options?: PortalAuthenticatorClientOptions,
): Promise<{ status: number; data: unknown } | null> {
  const secret = resolveSecret(options);
  if (!secret) return null;
  const fetchFn: FetchFn =
    options?.fetchFn ?? ((u, init) => fetch(u, init));
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-portal-secret': secret,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PORTAL_AUTH_TIMEOUT_MS),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  } catch (error) {
    console.warn('[portal-authenticator] 共通ポータルへの問い合わせをスキップ:', error);
    return null;
  }
}

/**
 * 本人キーがポータルの Authenticator 連携で守られているかを問い合わせる。
 * シークレット未設定・通信失敗・エラー応答では null を返す（fail-soft）。
 */
export async function fetchPortalCoverage(
  memberId: string,
  options?: PortalAuthenticatorClientOptions,
): Promise<PortalCoverage | null> {
  const identityKey = typeof memberId === 'string' ? memberId.trim() : '';
  if (!identityKey) return null;
  const res = await postPortalAuthenticator(
    PORTAL_COVERAGE_API_URL,
    buildPortalCoverageBody(identityKey),
    options,
  );
  if (!res || res.status < 200 || res.status >= 300) return null;
  return parsePortalCoverageResponse(res.data);
}

/**
 * ポータルの復旧ID＋6桁コードを検証する。
 * 正しければ、その製品に紐付いていた旧本人キー（memberId）を返す。
 * newMemberId（新端末の本人キー）は本家側の紐付け付け替えにも使われる。
 * シークレット未設定・通信失敗では 'unavailable' を返す（fail-soft。
 * 呼び出し側は汎用エラーとして扱い、製品単体の連携には影響しない）。
 */
export async function verifyPortalRecovery(
  recoveryId: string,
  code: string,
  newMemberId: string,
  options?: PortalAuthenticatorClientOptions,
): Promise<PortalRecoveryVerifyResult> {
  const res = await postPortalAuthenticator(
    PORTAL_VERIFY_RECOVERY_API_URL,
    buildPortalRecoveryBody(recoveryId, code, newMemberId),
    options,
  );
  if (!res) return { ok: false, reason: 'unavailable' };
  return parsePortalRecoveryResponse(res.status, res.data);
}
