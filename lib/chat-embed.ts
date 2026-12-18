// lib/chat-embed.ts
// チャット画面の iframe オーバーレイ表示（components/ChatOverlay.tsx）
// の埋め込みマーカー判定。
//
// オーバーレイは開く URL に ?embed=1 を付ける。オーバーレイの中で
// 開かれた画面は、自分が iframe の中であることを検知したら、外へ
// 出る入口（来場者画面へ戻る等）を出さず、閉じる操作は親側の
// 右上ボタンに任せる。これで iframe の中にもう1枚 iframe ができる
// 二重の重ね表示を防ぐ（初詣の lib/site-viewer.ts と同じ作法）。
// 検知は2通り: URL のマーカー（?embed=1）か、実際に iframe 内に
// 表示されているか（window.self !== window.top）。
import { useEffect, useState } from 'react';

/** URL に埋め込みマーカー（?embed=1）を付ける（純粋関数）。 */
export function withEmbedMarker(url: string): string {
  if (/[?&]embed=/.test(url)) return url;
  const hashIndex = url.indexOf('#');
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}embed=1${hash}`;
}

/** クエリ文字列に埋め込みマーカーがあるか（純粋関数）。 */
export function parseEmbedMarker(search: string | null | undefined): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('embed') === '1';
  } catch {
    return false;
  }
}

/**
 * この画面がオーバーレイ（iframe）の中で表示されているかを返すフック。
 * マーカー付き URL で開かれた場合と、実際に iframe 内にいる場合の
 * どちらでも true になる。判定できなければ false（従来どおり
 * 戻る入口を出す）。
 */
export function useEmbeddedView(): boolean {
  const [embedded, setEmbedded] = useState(false);
  useEffect(() => {
    try {
      if (
        parseEmbedMarker(window.location.search) ||
        window.self !== window.top
      ) {
        setEmbedded(true);
      }
    } catch {
      // 判定に失敗しても通常の入口表示は止めない
    }
  }, []);
  return embedded;
}
