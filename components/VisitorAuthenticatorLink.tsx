'use client';

// components/VisitorAuthenticatorLink.tsx
// Authenticator 連携の入口（来場者画面）。
//
// 本家（Push-taro本体）の AuthenticatorLink と同じ作法:
//   - トグル1つ＋認証画面（モーダル）1つに統一する。
//       初めての人 … Authenticatorアプリで開く（otpauth）＋6桁コード入力 → 連携が付く
//       機種変更の人 … 復旧ID＋6桁コード入力 → 以前の情報が移動して蘇る
//   - オフにする = 連携の解除（確認を挟み、サーバー側の種を削除する）
//   - 連携は任意。登録フローには干渉しない（認証の初期化は操作時にだけ行う）。
//
// FES 側の事情に合わせた点:
//   - 匿名サインインは lib/visitor-session の ensureVisitorUser に一本化する
//     （セッション枠の共用事故を避けるため、ここから直接 signInAnonymously
//     を呼ぶことは絶対にしない）。
//   - 文面は4言語辞書（lib/ui-text.ts）から引く。
//   - 引き継ぎが成功したら、閉じる時に画面を読み直す（本人キーが新しい
//     端末のものに切り替わり、登録状態の判定をやり直すため）。
// マイポータルへの1タップ追加（登録済みビューの大きなボタン1つ）:
//   - 未追加 … 「マイポータルに追加」。押すとサーバーが参加先タイルを
//     本家へ送り（POST /api/portal/add）、返ってきた入口 URL へ遷移する。
//     本家で既存の共通会員へ紐付く／無ければ作られ、追加完了の確認が
//     ポータル画面に出る。
//   - 追加済み … 「マイポータルに追加済み」。押すとポータルが開く。
//   - 追加済みかどうかはサーバーの控え（GET /api/portal/add）で判定し、
//     端末側の保存では判定しない。未登録ビューでは従来どおり
//     「共通ポータルを開く」（引き継ぎ・連携の入口）。
//
//   - 共通ポータルで連携済みの人は「連携済み（ポータル）」として表示し、
//     製品単体の連携は求めない（ポータルで1回連携すれば全製品が対象。
//     解除はポータル側で行うため、ここではトグルを操作できない）。
//     どちらも無い人には、ポータル連携の案内とポータルへのリンクも出す。
import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from '@/lib/firebase-client';
import { ensureVisitorUser } from '@/lib/visitor-session';
import { uiText } from '@/lib/ui-text';
import { buildUnifiedPortalSessionUrl } from '@/lib/portal-link-shared';
import type { Locale } from '@/lib/i18n';

const ACCENT = '#6D28D9';
const ON_GREEN = '#16a34a';

type Props = {
  locale: Locale;
  /** registered: 登録済みビュー用（案内文つき） / unregistered: 登録前用（引き継ぎ入口のみ） */
  mode: 'registered' | 'unregistered';
  /** この参加先のイベントID（マイポータルへの追加対象） */
  eventId: string;
};

type LinkState = 'loading' | 'off' | 'on';
type Branch = 'link' | 'recover';

const cardStyle: React.CSSProperties = {
  backgroundColor: '#ffffff',
  border: '1px solid #e2e8f0',
  borderRadius: 18,
  boxShadow: '0 2px 10px rgba(15, 23, 42, 0.07)',
  padding: 16,
  marginTop: 16,
  textAlign: 'left',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: 12,
  textAlign: 'center',
  fontSize: 17,
  letterSpacing: 2,
  border: '1px solid #cbd5e1',
  borderRadius: 12,
  backgroundColor: '#f8fafc',
  outline: 'none',
  boxSizing: 'border-box',
};

const primaryButtonStyle: React.CSSProperties = {
  width: '100%',
  padding: '12px 0',
  backgroundColor: ACCENT,
  color: '#ffffff',
  fontWeight: 700,
  border: 'none',
  borderRadius: 12,
  fontSize: 14,
  cursor: 'pointer',
};

const ghostButtonStyle: React.CSSProperties = {
  width: '100%',
  padding: '12px 0',
  backgroundColor: '#f1f5f9',
  color: '#475569',
  fontWeight: 700,
  border: 'none',
  borderRadius: 12,
  fontSize: 14,
  cursor: 'pointer',
};

export function VisitorAuthenticatorLink({ locale, mode, eventId }: Props) {
  const t = (key: Parameters<typeof uiText>[1], values?: Record<string, string>) =>
    uiText(locale, key, values);

  const [linkState, setLinkState] = useState<LinkState>('loading');
  const [linkedRecoveryId, setLinkedRecoveryId] = useState<string | null>(null);
  const [portalCovered, setPortalCovered] = useState(false);
  const [portalRecoveryId, setPortalRecoveryId] = useState<string | null>(null);
  // 共通ポータル入口の本人キー（状態APIが別名解決済みで返す）。
  // ブラウザ側で uid から導くと別名解決前キーになり、タイル同期の
  // identityKey と食い違って別会員を作り得るため、必ずサーバーから取る。
  const [memberId, setMemberId] = useState<string | null>(null);
  const [portalError, setPortalError] = useState('');
  // マイポータルへ追加済みか（サーバーの控えで判定。null = 取得中・不明）
  const [portalAdded, setPortalAdded] = useState<boolean | null>(null);
  const [portalAddBusy, setPortalAddBusy] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  // 「共通ポータルとは？」の説明の開閉
  const [portalAboutOpen, setPortalAboutOpen] = useState(false);
  const [branch, setBranch] = useState<Branch>(mode === 'unregistered' ? 'recover' : 'link');
  const [setup, setSetup] = useState<{ recoveryId: string; otpauthUri: string; secretBase32: string } | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [recoveryCopied, setRecoveryCopied] = useState(false);
  const [justLinkedId, setJustLinkedId] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState('');
  const [recoverId, setRecoverId] = useState('');
  const [recoverCode, setRecoverCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [doneMessage, setDoneMessage] = useState('');
  const [recovered, setRecovered] = useState(false);

  const [unlinkConfirmOpen, setUnlinkConfirmOpen] = useState(false);

  const identityRef = useRef<Promise<User> | null>(null);

  // 端末の本人セッションを用意する（無ければ端末認証でサインイン）
  const ensureIdentity = (): Promise<User> => {
    if (!identityRef.current) {
      identityRef.current = (async () => {
        const user = await ensureVisitorUser(auth);
        if (!user) throw new Error(t('authGenericError'));
        return user;
      })();
    }
    return identityRef.current;
  };

  const callApi = async (path: string, body: Record<string, unknown> = {}): Promise<any> => {
    const user = await ensureIdentity();
    const token = await user.getIdToken();
    const res = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' && data.error ? data.error : t('authGenericError'));
    }
    return data;
  };

  // 状態APIの応答を画面へ反映する（製品単体の連携＋ポータル連携）
  const applyStatusData = (data: any) => {
    setLinkState(data?.linked ? 'on' : 'off');
    setLinkedRecoveryId(data?.recoveryId || null);
    setPortalCovered(data?.portalCovered === true);
    setPortalRecoveryId(
      typeof data?.portalRecoveryId === 'string' && data.portalRecoveryId
        ? data.portalRecoveryId
        : null,
    );
    setMemberId(
      typeof data?.memberId === 'string' && data.memberId ? data.memberId : null,
    );
  };

  // 連携状態の取得（サインイン済みの場合のみ。未サインインならオフ扱い）
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setLinkState('off');
        setPortalCovered(false);
        setPortalRecoveryId(null);
        setMemberId(null);
        return;
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/authenticator/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          applyStatusData(data);
        } else {
          setLinkState('off');
        }
        // マイポータルへ追加済みか（登録済みビューのボタン表示の正）。
        // 取れなければ不明（null）のままにし、押した時点でサーバーが
        // 判定する（追加は冪等なので二重追加にはならない）。
        if (mode === 'registered') {
          try {
            const addRes = await fetch(
              `/api/portal/add?eventId=${encodeURIComponent(eventId)}`,
              { headers: { Authorization: `Bearer ${token}` } },
            );
            const addData = await addRes.json().catch(() => ({}));
            if (addRes.ok && typeof addData.added === 'boolean') {
              setPortalAdded(addData.added);
            }
          } catch {
            // 状態が取れなくてもボタン自体は使える
          }
        }
      } catch {
        setLinkState('off');
      }
    });
    return () => unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 認証画面を開く（トグルをオンにした時）
  const openAuthModal = () => {
    setError('');
    setDoneMessage('');
    setJustLinkedId(null);
    setRecovered(false);
    setBranch(mode === 'unregistered' ? 'recover' : 'link');
    setModalOpen(true);
  };

  // 初めての人: 連携の種の準備（モーダル表示中に1回だけ発行する）
  useEffect(() => {
    if (!modalOpen || branch !== 'link' || setup || doneMessage) return;
    let cancelled = false;
    (async () => {
      setBusy(true);
      setError('');
      try {
        const data = await callApi('/api/authenticator/start');
        if (!cancelled) {
          setSetup({ recoveryId: data.recoveryId, otpauthUri: data.otpauthUri, secretBase32: data.secretBase32 });
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen, branch]);

  // セットアップキーのコピー（失敗時は表示中のテキストを選択してもらう）
  const handleCopySecret = async () => {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.secretBase32);
      setSecretCopied(true);
      setTimeout(() => setSecretCopied(false), 2000);
    } catch {
      setSecretCopied(false);
    }
  };

  // 復旧IDのコピー（連携済み表示から。失敗時は表示中のテキストを選択してもらう）
  const handleCopyRecoveryId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setRecoveryCopied(true);
      setTimeout(() => setRecoveryCopied(false), 2000);
    } catch {
      setRecoveryCopied(false);
    }
  };

  const handleConfirmLink = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await callApi('/api/authenticator/confirm', { code: linkCode });
      setLinkState('on');
      setLinkedRecoveryId(data.recoveryId || setup?.recoveryId || null);
      setJustLinkedId(data.recoveryId || setup?.recoveryId || null);
      setDoneMessage(t('authLinkDone'));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await callApi('/api/authenticator/recover', {
        recoveryId: recoverId,
        code: recoverCode,
      });
      const viaPortal = data?.viaPortal === true;
      setRecovered(true);
      setDoneMessage(t(viaPortal ? 'authRecoverDonePortal' : 'authRecoverDone'));
      // 引き継ぎ後は連携の付き方が変わるため、状態を取り直して表示へ反映する
      // （ポータル経由では製品単体の連携は付かず、ポータル連携の対象になる）
      try {
        const status = await callApi('/api/authenticator/status');
        applyStatusData(status);
      } catch {
        if (viaPortal) {
          setPortalCovered(true);
          setPortalRecoveryId(recoverId.trim() || null);
        } else {
          setLinkState('on');
          setLinkedRecoveryId(recoverId);
        }
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    setBusy(true);
    setError('');
    try {
      await callApi('/api/authenticator/unlink');
      setLinkState('off');
      setLinkedRecoveryId(null);
      setSetup(null);
      setUnlinkConfirmOpen(false);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = () => {
    if (linkState === 'loading' || busy) return;
    // ポータル連携のみの場合はここでは解除できない（解除はポータルから）
    if (portalCovered && linkState !== 'on') return;
    if (linkState === 'on') {
      setError('');
      setUnlinkConfirmOpen(true);
    } else {
      openAuthModal();
    }
  };

  const closeModal = () => {
    setModalOpen(false);
    setLinkCode('');
    setRecoverCode('');
    setError('');
    setJustLinkedId(null);
    // 連携が付かなかった場合は、次に開いた時に連携の種を発行し直す
    if (linkState !== 'on') setSetup(null);
    // 引き継ぎ後は本人キーが切り替わっているため、画面を読み直して
    // 登録状態の判定からやり直す
    if (recovered) window.location.reload();
  };

  // 本人キーが分かるまでは素のポータル URL を出さない。キー無しで開くと
  // 本家はクッキーが無い場合に別の共通会員を作ってしまうため、押された
  // 時点で本人キーを取り直してからキー付き入口へ遷移する。取れなければ
  // 遷移せずエラーを出す。
  const portalUrl = memberId ? buildUnifiedPortalSessionUrl(memberId) : null;

  const handlePortalOpen = (clickEvent: React.MouseEvent<HTMLAnchorElement>) => {
    // 登録済みで未追加（または状態不明）… サーバーに追加を実行させて
    // から、返ってきた入口 URL（追加完了の確認つき）へ遷移する。
    // 追加に失敗したら遷移せず失敗を出す（追加できていないのに
    // ポータルだけ開いて「入っていない」状態にしない）。
    if (mode === 'registered' && portalAdded !== true) {
      clickEvent.preventDefault();
      if (portalAddBusy) return;
      setPortalError('');
      setPortalAddBusy(true);
      void (async () => {
        try {
          const data = await callApi('/api/portal/add', { eventId });
          const nextUrl =
            typeof data.portalUrl === 'string' && data.portalUrl
              ? data.portalUrl
              : null;
          if (!nextUrl) throw new Error(t('portalAddFailed'));
          setPortalAdded(true);
          window.location.href = nextUrl;
        } catch {
          setPortalError(t('portalAddFailed'));
          setPortalAddBusy(false);
        }
      })();
      return;
    }
    if (portalUrl) return; // キー付き入口への通常の遷移（クッキーが見える）
    clickEvent.preventDefault();
    void (async () => {
      try {
        const data = await callApi('/api/authenticator/status');
        applyStatusData(data);
        const resolvedMemberId =
          typeof data.memberId === 'string' && data.memberId
            ? data.memberId
            : null;
        if (!resolvedMemberId) throw new Error(t('authGenericError'));
        setPortalError('');
        window.location.href = buildUnifiedPortalSessionUrl(resolvedMemberId);
      } catch (err: any) {
        setPortalError(err?.message || t('authGenericError'));
      }
    })();
  };

  // iOS は otpauth リンクを標準の「パスワード」アプリで開くため、
  // Authenticator への登録はセットアップキー入力を主案内にする。
  const isIos =
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  // ボタンの表示（登録済みビューは追加の状態で出し分ける）
  const portalButtonLabel =
    mode !== 'registered'
      ? t('authPortalLinkLabel')
      : portalAddBusy
        ? t('portalAddBusy')
        : portalAdded === true
          ? t('portalAddedButton')
          : portalAdded === false
            ? t('portalAddButton')
            : t('authStatusLoading');
  const portalButtonNote =
    mode !== 'registered'
      ? null
      : portalAdded === true
        ? t('portalAddedNote')
        : t('portalAddNote');

  const isOn = linkState === 'on';
  // ポータル連携で守られているが、製品単体の連携は無い状態
  const isPortalOnly = portalCovered && !isOn;
  const showOn = isOn || isPortalOnly;

  return (
    <div style={cardStyle}>
      <h3 style={{ fontWeight: 800, fontSize: 14, margin: '0 0 8px', color: '#1e293b' }}>
        {t('authTitle')}
      </h3>
      <p style={{ fontSize: 12, color: '#475569', lineHeight: 1.7, margin: '0 0 4px' }}>
        {mode === 'registered' ? t('authIntroRegistered') : t('authIntroUnregistered')}
      </p>
      <p style={{ fontSize: 11, color: '#94a3b8', margin: '0 0 14px' }}>{t('authAppNote')}</p>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <span style={{ fontSize: 14, fontWeight: 700, color: '#1e293b' }}>{t('authToggleLabel')}</span>
          <span
            style={{
              marginLeft: 8,
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 999,
              backgroundColor: showOn ? '#dcfce7' : '#f1f5f9',
              color: showOn ? '#15803d' : '#64748b',
            }}
          >
            {linkState === 'loading'
              ? t('authStatusLoading')
              : isOn
                ? t('authStatusOn')
                : isPortalOnly
                  ? t('authStatusPortalOn')
                  : t('authStatusOff')}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={showOn}
          aria-label={t('authToggleLabel')}
          onClick={handleToggle}
          disabled={linkState === 'loading' || isPortalOnly}
          style={{
            position: 'relative',
            width: 56,
            height: 32,
            borderRadius: 999,
            border: 'none',
            transition: 'background-color 0.2s',
            flexShrink: 0,
            backgroundColor: showOn ? ON_GREEN : '#cbd5e1',
            opacity: linkState === 'loading' ? 0.5 : 1,
            cursor: isPortalOnly ? 'default' : 'pointer',
          }}
        >
          <span
            style={{
              position: 'absolute',
              top: 4,
              left: showOn ? 28 : 4,
              width: 24,
              height: 24,
              backgroundColor: '#ffffff',
              borderRadius: '50%',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.3)',
              transition: 'left 0.2s',
            }}
          />
        </button>
      </div>

      {/* 連携済み: 復旧IDは機種変更時に要るので、大きく出して控えてもらう */}
      {((isOn && linkedRecoveryId) || (isPortalOnly && portalRecoveryId)) && (
        <div
          style={{
            backgroundColor: '#f5f3ff',
            padding: 14,
            borderRadius: 14,
            marginTop: 12,
            textAlign: 'center',
          }}
        >
          <p
            style={{
              fontFamily: 'monospace',
              fontWeight: 800,
              fontSize: 20,
              letterSpacing: 2,
              color: '#1e293b',
              margin: '0 0 6px',
              wordBreak: 'break-all',
            }}
          >
            {isOn
              ? t('authRecoveryIdLine', { id: linkedRecoveryId ?? '' })
              : t('authPortalRecoveryIdLine', { id: portalRecoveryId ?? '' })}
          </p>
          <p style={{ fontSize: 12, color: '#475569', margin: '0 0 10px' }}>
            {t('authRecoveryIdKeepNote')}
          </p>
          <button
            type="button"
            onClick={() =>
              void handleCopyRecoveryId(
                (isOn ? linkedRecoveryId : portalRecoveryId) ?? '',
              )
            }
            style={{
              ...primaryButtonStyle,
              width: 'auto',
              padding: '10px 20px',
              fontSize: 13,
            }}
          >
            {recoveryCopied ? t('authCopied') : t('authCopy')}
          </button>
          <p style={{ fontSize: 11, color: '#475569', lineHeight: 1.7, margin: '12px 0 0' }}>
            {t('authRecoveryNeedsBoth')}
          </p>
          <p style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.7, margin: '6px 0 0' }}>
            {t('authAuthenticatorSyncNote')}
          </p>
        </div>
      )}

      {/* 共通ポータルの連携案内（状態の説明だけ。ポータルへの入口は
          下の共通ブロックに一本化） */}
      {linkState !== 'loading' && (isPortalOnly || (isOn && portalCovered)) && (
        <div style={{ marginTop: 12 }}>
          <p style={{ fontSize: 11, color: '#475569', lineHeight: 1.7, margin: '0 0 4px' }}>
            {t('authPortalCoveredNote')}
          </p>
          {isPortalOnly && (
            <p style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.7, margin: 0 }}>
              {t('authPortalUnlinkNote')}
            </p>
          )}
        </div>
      )}
      {linkState !== 'loading' && !isOn && !portalCovered && (
        <div style={{ marginTop: 12 }}>
          <p style={{ fontSize: 11, color: '#475569', lineHeight: 1.7, margin: 0 }}>
            {t('authPortalNote')}
          </p>
        </div>
      )}

      {/* 共通ポータルへの入口（このカード内ではここ1か所だけ）。
          以前は小さなボタンと画面側のボタンが重なって2つ並び、
          目立たなかったため、大きなボタンに一本化した。説明ボタンで
          共通ポータルの説明を開ける。 */}
      <div style={{ marginTop: 14 }}>
        <a
          href={portalUrl ?? '#'}
          onClick={handlePortalOpen}
          aria-disabled={portalAddBusy || undefined}
          {...(portalUrl && (mode !== 'registered' || portalAdded === true)
            ? { target: '_blank', rel: 'noreferrer' }
            : {})}
          style={{
            ...primaryButtonStyle,
            display: 'block',
            textAlign: 'center',
            textDecoration: 'none',
            boxSizing: 'border-box',
            ...(mode === 'registered' && portalAdded === true
              ? {
                  backgroundColor: '#ffffff',
                  color: '#15803d',
                  border: '2px solid #16a34a',
                }
              : {}),
            opacity: portalAddBusy ? 0.6 : 1,
          }}
        >
          {mode === 'registered' && portalAdded === true ? '✓ ' : ''}
          {portalButtonLabel}
        </a>
        {portalButtonNote && (
          <p
            style={{
              fontSize: 11.5,
              color: '#64748b',
              lineHeight: 1.7,
              margin: '8px 0 0',
              textAlign: 'center',
            }}
          >
            {portalButtonNote}
          </p>
        )}
        {portalError && (
          <p style={{ fontSize: 12, color: '#dc2626', fontWeight: 700, margin: '8px 0 0', textAlign: 'center' }}>
            {portalError}
          </p>
        )}
        <button
          type="button"
          onClick={() => setPortalAboutOpen((open) => !open)}
          aria-expanded={portalAboutOpen}
          style={{
            display: 'block',
            margin: '8px auto 0',
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 700,
            color: ACCENT,
            backgroundColor: '#ffffff',
            border: `1px solid ${ACCENT}`,
            borderRadius: 999,
            cursor: 'pointer',
          }}
        >
          {t('portalAboutButton')} {portalAboutOpen ? '▲' : '▼'}
        </button>
        {portalAboutOpen && (
          <p
            style={{
              fontSize: 12.5,
              color: '#334155',
              lineHeight: 1.8,
              margin: '10px 0 0',
              whiteSpace: 'pre-line',
            }}
          >
            {t('portalAboutBody')}
          </p>
        )}
      </div>

      {/* 認証画面（モーダル） */}
      {modalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.7)',
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={closeModal}
        >
          <div
            style={{
              backgroundColor: '#ffffff',
              borderRadius: 24,
              padding: 24,
              maxWidth: 380,
              width: '100%',
              boxShadow: '0 20px 50px rgba(15, 23, 42, 0.35)',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxSizing: 'border-box',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ fontWeight: 800, fontSize: 16, margin: '0 0 12px', textAlign: 'center', color: '#1e293b' }}>
              {t('authModalTitle')}
            </h3>

            {doneMessage ? (
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 38, marginBottom: 10 }}>✅</div>
                <p style={{ fontSize: 14, fontWeight: 700, color: '#1e293b', margin: '0 0 16px' }}>{doneMessage}</p>
                {justLinkedId && (
                  <div
                    style={{
                      backgroundColor: '#f5f3ff',
                      padding: 16,
                      borderRadius: 16,
                      marginBottom: 16,
                    }}
                  >
                    <p
                      style={{
                        fontFamily: 'monospace',
                        fontWeight: 800,
                        fontSize: 22,
                        letterSpacing: 2,
                        color: '#1e293b',
                        margin: '0 0 8px',
                        wordBreak: 'break-all',
                      }}
                    >
                      {t('authRecoveryIdLine', { id: justLinkedId })}
                    </p>
                    <p style={{ fontSize: 12.5, fontWeight: 700, color: '#1e293b', lineHeight: 1.7, margin: '0 0 6px' }}>
                      {t('authRecoveryIdKeepNote')}
                    </p>
                    <p style={{ fontSize: 12, color: '#475569', lineHeight: 1.7, margin: '0 0 12px' }}>
                      {t('authSaveScreenshotNote')}
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCopyRecoveryId(justLinkedId)}
                      style={{
                        ...primaryButtonStyle,
                        width: 'auto',
                        padding: '10px 20px',
                        fontSize: 13,
                      }}
                    >
                      {recoveryCopied ? t('authCopied') : t('authCopy')}
                    </button>
                    <p style={{ fontSize: 11, color: '#94a3b8', lineHeight: 1.7, margin: '12px 0 0' }}>
                      {t('authAuthenticatorSyncNote')}
                    </p>
                  </div>
                )}
                <button onClick={closeModal} style={primaryButtonStyle}>
                  {t('authClose')}
                </button>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', backgroundColor: '#e2e8f0', padding: 4, borderRadius: 12, marginBottom: 16 }}>
                  <button
                    onClick={() => { setBranch('link'); setError(''); }}
                    style={{
                      flex: 1,
                      padding: '8px 0',
                      fontSize: 12,
                      fontWeight: 700,
                      border: 'none',
                      borderRadius: 9,
                      cursor: 'pointer',
                      backgroundColor: branch === 'link' ? '#ffffff' : 'transparent',
                      boxShadow: branch === 'link' ? '0 1px 3px rgba(15, 23, 42, 0.15)' : 'none',
                      color: branch === 'link' ? '#1e293b' : '#64748b',
                    }}
                  >
                    {t('authBranchFirst')}
                  </button>
                  <button
                    onClick={() => { setBranch('recover'); setError(''); }}
                    style={{
                      flex: 1,
                      padding: '8px 0',
                      fontSize: 12,
                      fontWeight: 700,
                      border: 'none',
                      borderRadius: 9,
                      cursor: 'pointer',
                      backgroundColor: branch === 'recover' ? '#ffffff' : 'transparent',
                      boxShadow: branch === 'recover' ? '0 1px 3px rgba(15, 23, 42, 0.15)' : 'none',
                      color: branch === 'recover' ? '#1e293b' : '#64748b',
                    }}
                  >
                    {t('authBranchRecover')}
                  </button>
                </div>

                {branch === 'link' ? (
                  <div>
                    <ol
                      style={{
                        fontSize: 12.5,
                        color: '#1e293b',
                        lineHeight: 1.8,
                        margin: '0 0 12px',
                        paddingLeft: 20,
                      }}
                    >
                      <li>{t('authStep1')}</li>
                      <li>{t('authStep2')}</li>
                      <li>{t('authStep3')}</li>
                    </ol>
                    <p style={{ fontSize: 12, color: '#475569', lineHeight: 1.7, margin: '0 0 12px' }}>
                      {t('authLinkIntro')}
                    </p>
                    <p style={{ fontSize: 11, color: '#64748b', lineHeight: 1.7, margin: '0 0 12px' }}>
                      {t('authPortalNote')}{' '}
                      <a
                        href={portalUrl ?? '#'}
                        onClick={handlePortalOpen}
                        {...(portalUrl ? { target: '_blank', rel: 'noreferrer' } : {})}
                        style={{ color: ACCENT, fontWeight: 700 }}
                      >
                        {t('authPortalLinkLabel')}
                      </a>
                    </p>
                    {setup ? (
                      <>
                        {/* 同じスマホ用: otpauth ディープリンクで Authenticator を開く
                            （自分の画面のQRは自分のスマホでは読めないため） */}
                        <a
                          href={setup.otpauthUri}
                          style={{
                            ...(isIos ? ghostButtonStyle : primaryButtonStyle),
                            display: 'block',
                            textAlign: 'center',
                            textDecoration: 'none',
                            boxSizing: 'border-box',
                            marginBottom: 8,
                          }}
                        >
                          {t('authOpenAppButton')}
                        </a>
                        <p style={{ textAlign: 'center', fontSize: 11, color: '#94a3b8', margin: '0 0 12px' }}>
                          {isIos ? t('authIosNote') : t('authOpenAppBody')}
                        </p>
                        <p style={{ textAlign: 'center', fontSize: 12, color: '#64748b', margin: '0 0 4px' }}>
                          {t('authRecoveryIdCaption')}
                        </p>
                        <p style={{ textAlign: 'center', fontFamily: 'monospace', fontWeight: 700, fontSize: 18, letterSpacing: 3, color: '#1e293b', margin: '0 0 16px' }}>
                          {setup.recoveryId}
                        </p>
                        <div style={{ backgroundColor: '#fdf3f2', padding: 16, borderRadius: 16, marginBottom: 16 }}>
                          <p style={{ fontSize: 12, fontWeight: 700, color: '#1e293b', margin: '0 0 8px' }}>
                            {t('authSetupKeyTitle')}
                          </p>
                          <p style={{ fontSize: 11, color: '#475569', lineHeight: 1.7, margin: '0 0 12px' }}>
                            {t('authSetupKeyBody')}
                          </p>
                          <p style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 15, letterSpacing: 2, color: '#1e293b', wordBreak: 'break-all', margin: '0 0 12px' }}>
                            {setup.secretBase32.replace(/(.{4})/g, '$1 ').trim()}
                          </p>
                          <button
                            type="button"
                            onClick={handleCopySecret}
                            style={{
                              ...primaryButtonStyle,
                              width: 'auto',
                              padding: '10px 20px',
                              fontSize: 13,
                            }}
                          >
                            {secretCopied ? t('authCopied') : t('authCopy')}
                          </button>
                        </div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={linkCode}
                          onChange={(e) => setLinkCode(e.target.value)}
                          placeholder={t('authCodePlaceholder')}
                          style={{ ...inputStyle, marginBottom: 12 }}
                        />
                        <button
                          onClick={handleConfirmLink}
                          disabled={busy || linkCode.replace(/\s/g, '').length !== 6}
                          style={{
                            ...primaryButtonStyle,
                            backgroundColor: busy || linkCode.replace(/\s/g, '').length !== 6 ? '#cbd5e1' : ACCENT,
                          }}
                        >
                          {busy ? t('authBusyConfirm') : t('authLinkButton')}
                        </button>
                      </>
                    ) : (
                      <p style={{ textAlign: 'center', fontSize: 14, color: '#94a3b8', padding: '32px 0', margin: 0 }}>
                        {busy ? t('authPreparing') : t('authQrFailed')}
                      </p>
                    )}
                  </div>
                ) : (
                  <div>
                    <p style={{ fontSize: 12, color: '#475569', lineHeight: 1.7, margin: '0 0 8px' }}>
                      {t('authRecoverIntro')}
                    </p>
                    <p style={{ fontSize: 12.5, fontWeight: 700, color: '#92400e', lineHeight: 1.7, margin: '0 0 12px' }}>
                      {t('authRecoverMoveNote')}
                    </p>
                    <p style={{ fontSize: 11, color: '#64748b', lineHeight: 1.7, margin: '0 0 12px' }}>
                      {t('authRecoverPortalNote')}
                    </p>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#64748b', marginBottom: 4 }}>
                      {t('authRecoveryIdInputLabel')}
                    </label>
                    <input
                      type="text"
                      value={recoverId}
                      onChange={(e) => setRecoverId(e.target.value)}
                      placeholder={t('authRecoveryIdPlaceholder')}
                      style={{ ...inputStyle, fontFamily: 'monospace', fontSize: 15, marginBottom: 12 }}
                    />
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#64748b', marginBottom: 4 }}>
                      {t('authCodeLabel')}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={recoverCode}
                      onChange={(e) => setRecoverCode(e.target.value)}
                      placeholder={t('authCodePlaceholder')}
                      style={{ ...inputStyle, marginBottom: 12 }}
                    />
                    <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: 12, marginBottom: 12 }}>
                      <p style={{ fontSize: 11, color: '#92400e', fontWeight: 700, lineHeight: 1.7, margin: 0 }}>
                        {t('authRecoverWarning')}
                      </p>
                    </div>
                    <button
                      onClick={handleRecover}
                      disabled={busy || !recoverId.trim() || recoverCode.replace(/\s/g, '').length !== 6}
                      style={{
                        ...primaryButtonStyle,
                        backgroundColor:
                          busy || !recoverId.trim() || recoverCode.replace(/\s/g, '').length !== 6 ? '#cbd5e1' : ACCENT,
                      }}
                    >
                      {busy ? t('authBusyConfirm') : t('authRecoverButton')}
                    </button>
                  </div>
                )}

                {error && (
                  <p style={{ fontSize: 12, color: '#dc2626', fontWeight: 700, marginTop: 12, textAlign: 'center' }}>{error}</p>
                )}
                <button onClick={closeModal} style={{ ...ghostButtonStyle, marginTop: 12 }}>
                  {t('authCancel')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 解除の確認 */}
      {unlinkConfirmOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.7)',
            zIndex: 100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setUnlinkConfirmOpen(false)}
        >
          <div
            style={{
              backgroundColor: '#ffffff',
              borderRadius: 24,
              padding: 24,
              maxWidth: 320,
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 20px 50px rgba(15, 23, 42, 0.35)',
              boxSizing: 'border-box',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ fontWeight: 800, fontSize: 16, margin: '0 0 8px', color: '#1e293b' }}>{t('authUnlinkTitle')}</h3>
            <p style={{ fontSize: 12, color: '#64748b', lineHeight: 1.7, margin: '0 0 16px' }}>{t('authUnlinkBody')}</p>
            {error && (
              <p style={{ fontSize: 12, color: '#dc2626', fontWeight: 700, margin: '0 0 12px' }}>{error}</p>
            )}
            <button
              onClick={handleUnlink}
              disabled={busy}
              style={{
                ...primaryButtonStyle,
                backgroundColor: busy ? '#cbd5e1' : '#dc2626',
                marginBottom: 8,
              }}
            >
              {busy ? t('authUnlinkBusy') : t('authUnlinkButton')}
            </button>
            <button onClick={() => setUnlinkConfirmOpen(false)} style={ghostButtonStyle}>
              {t('authCancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
