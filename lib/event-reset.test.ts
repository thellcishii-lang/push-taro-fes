import { describe, expect, it } from 'vitest';
import {
  EVENT_SUBCOLLECTIONS,
  groupSubscriberTokensByChannelTopic,
  groupSubscriberTokensByLocale,
  resetTargets,
} from './event-reset';
import { channelTopic } from './event';
import { SUPPORTED_LOCALES } from './i18n';

describe('resetTargets', () => {
  it('方式A（full-daily）の日次リセットは全サブコレクションを消す', () => {
    expect(resetTargets('full-daily', 'daily')).toEqual([
      EVENT_SUBCOLLECTIONS.subscribers,
      EVENT_SUBCOLLECTIONS.members,
      EVENT_SUBCOLLECTIONS.claims,
      EVENT_SUBCOLLECTIONS.redemptions,
    ]);
  });

  it('方式B（keep-phones）の日次リセットは購読だけを消し、電話番号と記録は保持する', () => {
    expect(resetTargets('keep-phones', 'daily')).toEqual([
      EVENT_SUBCOLLECTIONS.subscribers,
    ]);
  });

  it('終了処理は方式によらず全サブコレクションを消す（登録情報消去）', () => {
    const all = [
      EVENT_SUBCOLLECTIONS.subscribers,
      EVENT_SUBCOLLECTIONS.members,
      EVENT_SUBCOLLECTIONS.claims,
      EVENT_SUBCOLLECTIONS.redemptions,
      EVENT_SUBCOLLECTIONS.timetable,
    ];
    expect(resetTargets('full-daily', 'finalize')).toEqual(all);
    expect(resetTargets('keep-phones', 'finalize')).toEqual(all);
  });
});

describe('groupSubscriberTokensByLocale', () => {
  it('トークンを言語ごとに分ける', () => {
    const byLocale = groupSubscriberTokensByLocale([
      { fcmToken: 'tok-ja-1', lang: 'ja' },
      { fcmToken: 'tok-en-1', lang: 'en' },
      { fcmToken: 'tok-ja-2', lang: 'ja' },
    ]);
    expect(byLocale.get('ja')).toEqual(['tok-ja-1', 'tok-ja-2']);
    expect(byLocale.get('en')).toEqual(['tok-en-1']);
    expect(byLocale.size).toBe(2);
  });

  it('トークンの無いドキュメントは対象外にする', () => {
    const byLocale = groupSubscriberTokensByLocale([
      { lang: 'ja' },
      { fcmToken: '', lang: 'ja' },
      { fcmToken: 123, lang: 'ja' },
      { fcmToken: 'tok-1', lang: 'ja' },
    ]);
    expect(byLocale.get('ja')).toEqual(['tok-1']);
    expect(byLocale.size).toBe(1);
  });

  it('言語が無い・不正なドキュメントは既定言語（ja）に寄せる', () => {
    const byLocale = groupSubscriberTokensByLocale([
      { fcmToken: 'tok-1' },
      { fcmToken: 'tok-2', lang: 'fr' },
    ]);
    expect(byLocale.get('ja')).toEqual(['tok-1', 'tok-2']);
  });

  it('空入力では空の Map を返す', () => {
    expect(groupSubscriberTokensByLocale([]).size).toBe(0);
  });

  it('複数トークンのドキュメントは全トークンを対象にする', () => {
    const byLocale = groupSubscriberTokensByLocale([
      { fcmToken: 'tok-2', fcmTokens: ['tok-1', 'tok-2'], lang: 'ja' },
    ]);
    expect(byLocale.get('ja')).toEqual(['tok-1', 'tok-2']);
  });
});

describe('groupSubscriberTokensByChannelTopic', () => {
  it('全チャンネル×全言語のトピックに全トークンを対象にする', () => {
    const byTopic = groupSubscriberTokensByChannelTopic(
      [
        { fcmToken: 'tok-2', fcmTokens: ['tok-1', 'tok-2'], lang: 'ja' },
        { fcmToken: 'tok-3', lang: 'en' },
      ],
      'event-1',
      ['ch-1', 'ch-2'],
    );
    expect(byTopic.size).toBe(2 * SUPPORTED_LOCALES.length);
    expect(byTopic.get(channelTopic('event-1', 'ch-1', 'ja'))).toEqual([
      'tok-1',
      'tok-2',
      'tok-3',
    ]);
    expect(byTopic.get(channelTopic('event-1', 'ch-2', 'en'))).toEqual([
      'tok-1',
      'tok-2',
      'tok-3',
    ]);
  });

  it('チャンネルが無ければ空の Map を返す', () => {
    expect(
      groupSubscriberTokensByChannelTopic([{ fcmToken: 'tok-1' }], 'event-1', [])
        .size,
    ).toBe(0);
  });

  it('トークンが無ければ空の Map を返す', () => {
    expect(
      groupSubscriberTokensByChannelTopic([{ lang: 'ja' }], 'event-1', ['ch-1'])
        .size,
    ).toBe(0);
  });
});
