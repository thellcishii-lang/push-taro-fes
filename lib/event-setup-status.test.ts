// lib/event-setup-status.test.ts
// ガイド付きセットアップの状況導出: 実データから完了／未完了を導き、
// next が必須の未完了を優先すること、集金項目が無いことを固定する。
import { describe, expect, it } from 'vitest';
import { deriveSetupStatus, type SetupCounts } from './event-setup-status';
import { emptyEventChatSettings } from './event-chat-settings';
import type { EventConfig } from './event';

function makeEvent(partial: Partial<EventConfig> = {}): EventConfig {
  return {
    id: 'event-1',
    name: 'テストフェス',
    ownerUid: 'owner-1',
    startDate: '2026-11-07',
    endDate: '2026-11-09',
    resetMode: 'full-daily',
    resetTime: '00:00',
    subscriberCap: 50_000,
    defaultLocale: 'ja',
    admissionQrEnabled: false,
    links: [],
    channels: [],
    venueMap: null,
    pins: [],
    appIconUrl: null,
    bandDisplayName: null,
    couponCap: 100,
    chat: emptyEventChatSettings(),
    backupRetentionDays: 30,
    status: 'draft',
    lastResetDate: null,
    finalizedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...partial,
  };
}

const EMPTY_COUNTS: SetupCounts = {
  exhibitors: 0,
  coupons: 0,
  activeCoupons: 0,
  timetableEntries: 0,
  infoPdfs: 0,
  pushScheduled: 0,
  pushSent: 0,
};

describe('deriveSetupStatus', () => {
  it('未設定のイベントではタイムテーブルが next になる（必須優先）', () => {
    const status = deriveSetupStatus(makeEvent(), EMPTY_COUNTS, 'https://example.com/');
    expect(status.next?.key).toBe('timetable');
    expect(status.progress.requiredDone).toBe(2); // name + period
    expect(status.progress.requiredTotal).toBe(6);
    expect(status.links.visitor).toBe('https://example.com/e/event-1');
    expect(status.links.console).toBe('https://example.com/event-admin/event-1');
  });

  it('実データで完了が導かれる', () => {
    const status = deriveSetupStatus(
      makeEvent({
        status: 'live',
        channels: [{ id: 'ch-1', name: 'メイン' }],
        venueMap: { lat: 35.0, lng: 139.0, zoom: 16 },
        pins: [{ id: 'p1', label: 'ステージ', lat: 35.0, lng: 139.0 }],
        bandDisplayName: 'テストフェス2026',
        appIconUrl: 'https://example.com/icon.png',
        chat: { ...emptyEventChatSettings(), enabled: true, inquiryEnabled: true },
      }),
      {
        exhibitors: 3,
        coupons: 5,
        activeCoupons: 4,
        timetableEntries: 12,
        infoPdfs: 1,
        pushScheduled: 1,
        pushSent: 0,
      },
      'https://example.com',
    );
    const byKey = new Map(status.items.map((item) => [item.key, item]));
    expect(byKey.get('timetable')?.status).toBe('done');
    expect(byKey.get('exhibitors')?.status).toBe('done');
    expect(byKey.get('coupons')?.detail).toContain('公開中 4 件');
    expect(byKey.get('channels')?.status).toBe('done');
    expect(byKey.get('venueMap')?.detail).toContain('ピン 1 件');
    expect(byKey.get('status')?.status).toBe('done');
    expect(status.progress.requiredDone).toBe(6);
    // 残りは任意項目（links / admissionQr）だけ
    expect(status.next?.required).toBe(false);
  });

  it('全項目完了なら next は null', () => {
    const status = deriveSetupStatus(
      makeEvent({
        status: 'live',
        admissionQrEnabled: true,
        links: [{ title: '公式サイト', url: 'https://example.com' }],
        channels: [{ id: 'ch-1', name: 'メイン' }],
        venueMap: { lat: 35.0, lng: 139.0, zoom: 16 },
        bandDisplayName: '表示名',
        appIconUrl: 'https://example.com/icon.png',
        chat: { ...emptyEventChatSettings(), enabled: true },
      }),
      {
        exhibitors: 1,
        coupons: 1,
        activeCoupons: 1,
        timetableEntries: 1,
        infoPdfs: 1,
        pushScheduled: 0,
        pushSent: 1,
      },
      'https://example.com',
    );
    expect(status.next).toBeNull();
    expect(status.progress.done).toBe(status.progress.total);
  });

  it('集金の項目は無い（出店料の集金は EVENT の担当）', () => {
    const status = deriveSetupStatus(makeEvent(), EMPTY_COUNTS, 'https://example.com');
    for (const item of status.items) {
      expect(item.label).not.toContain('集金');
      expect(item.hint).not.toContain('出店料');
    }
  });

  it('管理画面操作の項目は console、画像の項目は image になる', () => {
    const status = deriveSetupStatus(makeEvent(), EMPTY_COUNTS, 'https://example.com');
    const byKey = new Map(status.items.map((item) => [item.key, item]));
    expect(byKey.get('venueMap')?.via).toBe('console');
    expect(byKey.get('infoPdfs')?.via).toBe('console');
    expect(byKey.get('appIcon')?.via).toBe('image');
    expect(byKey.get('timetable')?.via).toBe('ai');
  });
});
