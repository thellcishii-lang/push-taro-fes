// lib/exhibitor-session-uid.test.ts
import { describe, expect, it } from 'vitest';
import {
  exhibitorSessionScope,
  exhibitorSessionUid,
  parseExhibitorSessionUid,
} from './exhibitor-session-uid';

describe('exhibitorSessionUid / parseExhibitorSessionUid', () => {
  it('組み立てた uid を分解すると同じ所属が戻る', () => {
    const uid = exhibitorSessionUid('event-1', 'exhibitor-1');
    expect(uid).toBe('exhibitor:event-1:exhibitor-1');
    expect(parseExhibitorSessionUid(uid)).toEqual({
      eventId: 'event-1',
      exhibitorId: 'exhibitor-1',
    });
  });

  it('出店者セッションでない uid は null', () => {
    expect(parseExhibitorSessionUid(null)).toBeNull();
    expect(parseExhibitorSessionUid(undefined)).toBeNull();
    expect(parseExhibitorSessionUid('')).toBeNull();
    // 主催者の通常セッション（Auth アカウントの uid）
    expect(parseExhibitorSessionUid('b83AwotzfcYOnbGOaSDmLS0XKAi2')).toBeNull();
    // 形が壊れているもの
    expect(parseExhibitorSessionUid('exhibitor:event-1')).toBeNull();
    expect(parseExhibitorSessionUid('exhibitor::exhibitor-1')).toBeNull();
    expect(parseExhibitorSessionUid('exhibitor:event-1:')).toBeNull();
    expect(parseExhibitorSessionUid('exhibitor:event-1:exhibitor-1:extra')).toBeNull();
    expect(parseExhibitorSessionUid('visitor:event-1:exhibitor-1')).toBeNull();
  });
});

describe('exhibitorSessionScope', () => {
  it('自分のイベントのセッションは own、別イベントは foreign、それ以外は none', () => {
    const ownUid = exhibitorSessionUid('event-1', 'exhibitor-1');
    const otherUid = exhibitorSessionUid('event-2', 'exhibitor-9');
    expect(exhibitorSessionScope(ownUid, 'event-1')).toBe('own');
    expect(exhibitorSessionScope(otherUid, 'event-1')).toBe('foreign');
    expect(exhibitorSessionScope(ownUid, 'event-2')).toBe('foreign');
    expect(exhibitorSessionScope(null, 'event-1')).toBe('none');
    expect(exhibitorSessionScope('some-organizer-uid', 'event-1')).toBe('none');
  });
});
