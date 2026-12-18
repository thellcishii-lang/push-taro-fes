// lib/chat-hub.test.ts
// トーク一覧（ハブ）の行の並び替えと時刻表示のテスト。
// 並びの約束（LINE と同じ）:
// - 最新の活動（発言/投稿）がある行が新しい順に上へ来る
// - 活動の無い行は下に、既定の順序（defaultOrder）で並ぶ
// - 元の配列は書き換えない
import { describe, expect, it } from 'vitest';
import {
  chatIconOrDefault,
  formatHubTime,
  isChatIconImageUrl,
  sortHubRows,
  type HubRow,
} from './chat-hub';

function row(partial: Partial<HubRow> & { key: string }): HubRow {
  return {
    kind: 'organizer',
    name: partial.key,
    comment: '',
    icon: '⛩️',
    preview: '',
    lastActivityAt: null,
    unread: 0,
    defaultOrder: 0,
    ...partial,
  };
}

describe('sortHubRows（新着順）', () => {
  it('活動の新しい行が上に来る', () => {
    const rows = [
      row({ key: 'a', lastActivityAt: '2026-12-05T10:00:00.000Z' }),
      row({ key: 'b', lastActivityAt: '2026-12-05T12:00:00.000Z' }),
      row({ key: 'c', lastActivityAt: '2026-12-05T11:00:00.000Z' }),
    ];
    expect(sortHubRows(rows).map((r) => r.key)).toEqual(['b', 'c', 'a']);
  });

  it('活動の無い行は活動のある行より下に、既定順で並ぶ', () => {
    const rows = [
      row({ key: 'theme', lastActivityAt: null, defaultOrder: 40 }),
      row({ key: 'organizer', lastActivityAt: null, defaultOrder: 0 }),
      row({
        key: 'sns',
        lastActivityAt: '2026-12-05T09:00:00.000Z',
        defaultOrder: 50,
      }),
      row({ key: 'open', lastActivityAt: null, defaultOrder: 30 }),
    ];
    expect(sortHubRows(rows).map((r) => r.key)).toEqual([
      'sns',
      'organizer',
      'open',
      'theme',
    ]);
  });

  it('同じ時刻の行は既定順で安定する', () => {
    const at = '2026-12-05T10:00:00.000Z';
    const rows = [
      row({ key: 'b', lastActivityAt: at, defaultOrder: 20 }),
      row({ key: 'a', lastActivityAt: at, defaultOrder: 10 }),
    ];
    expect(sortHubRows(rows).map((r) => r.key)).toEqual(['a', 'b']);
  });

  it('元の配列を書き換えない', () => {
    const rows = [
      row({ key: 'a', lastActivityAt: '2026-12-05T10:00:00.000Z' }),
      row({ key: 'b', lastActivityAt: '2026-12-05T12:00:00.000Z' }),
    ];
    const sorted = sortHubRows(rows);
    expect(rows.map((r) => r.key)).toEqual(['a', 'b']);
    expect(sorted).not.toBe(rows);
  });

  it('不正な日時は活動なしとして扱う', () => {
    const rows = [
      row({ key: 'bad', lastActivityAt: 'not-a-date', defaultOrder: 0 }),
      row({
        key: 'good',
        lastActivityAt: '2026-12-05T10:00:00.000Z',
        defaultOrder: 10,
      }),
    ];
    expect(sortHubRows(rows).map((r) => r.key)).toEqual(['good', 'bad']);
  });
});

describe('formatHubTime（行の右端の時刻）', () => {
  // 表示は端末のローカル時刻基準。テストは実行環境のタイムゾーンに
  // 依存しないよう、ローカル時刻から組み立てた日時で検証する。
  const now = new Date(2026, 11, 5, 15, 30);
  const iso = (d: Date) => d.toISOString();

  it('当日は HH:mm', () => {
    expect(formatHubTime(iso(new Date(2026, 11, 5, 9, 5)), now, '昨日')).toBe(
      '09:05',
    );
  });

  it('前日は「昨日」ラベル', () => {
    expect(
      formatHubTime(iso(new Date(2026, 11, 4, 23, 59)), now, '昨日'),
    ).toBe('昨日');
  });

  it('それより前は M/D', () => {
    expect(formatHubTime(iso(new Date(2026, 10, 30, 10, 0)), now, '昨日')).toBe(
      '11/30',
    );
  });

  it('活動なし・不正な日時は空文字', () => {
    expect(formatHubTime(null, now, '昨日')).toBe('');
    expect(formatHubTime('not-a-date', now, '昨日')).toBe('');
  });
});

describe('チャットアイコンの判定（isChatIconImageUrl / chatIconOrDefault）', () => {
  it('https の URL だけを画像アイコンとみなす', () => {
    expect(isChatIconImageUrl('https://example.com/icon.jpg')).toBe(true);
    expect(isChatIconImageUrl('⛩️')).toBe(false);
    expect(isChatIconImageUrl('http://example.com/icon.jpg')).toBe(false);
    expect(isChatIconImageUrl('')).toBe(false);
  });

  it('アイコン URL があればそれを、無ければ既定の絵文字を返す', () => {
    expect(chatIconOrDefault('https://example.com/i.jpg', '⛩️')).toBe(
      'https://example.com/i.jpg',
    );
    expect(chatIconOrDefault(null, '⛩️')).toBe('⛩️');
    expect(chatIconOrDefault(undefined, '🏮')).toBe('🏮');
    expect(chatIconOrDefault('', '👤')).toBe('👤');
  });
});
