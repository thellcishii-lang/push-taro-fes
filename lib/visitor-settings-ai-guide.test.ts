// lib/visitor-settings-ai-guide.test.ts
// 来場者画面設定の AI ガイド本文: エンドポイント URL の組み立てと、
// 表示名の提案（「表示名を変更しますか」）の作法が含まれることを検証する。
import { describe, expect, it } from 'vitest';
import { buildVisitorSettingsAiGuide } from './visitor-settings-ai-guide';

describe('buildVisitorSettingsAiGuide', () => {
  it('origin と eventId からエンドポイント URL を組み立てる', () => {
    const guide = buildVisitorSettingsAiGuide(
      'https://example.com/',
      'event-1',
    );
    expect(guide).toContain(
      'GET https://example.com/api/ai/v1/events/event-1/visitor-settings',
    );
    expect(guide).toContain(
      'PUT https://example.com/api/ai/v1/events/event-1/visitor-settings',
    );
  });

  it('表示名の提案と同意の作法を含む', () => {
    const guide = buildVisitorSettingsAiGuide('https://example.com', 'e1');
    expect(guide).toContain('表示名を変更しますか');
    expect(guide).toContain('同意なしに勝手に変えないでください');
  });

  it('未設定はイベント名表示に戻ることを伝える', () => {
    const guide = buildVisitorSettingsAiGuide('https://example.com', 'e1');
    expect(guide).toContain('bandDisplayName');
    expect(guide).toContain('null');
  });
});
