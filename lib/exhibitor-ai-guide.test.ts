// lib/exhibitor-ai-guide.test.ts
// 自分専用AIキー向けガイドと接続メッセージの組み立て。
// ガイドには全エンドポイントと確認カードの規則が入り、接続
// メッセージにはガイドURLとキーが1回だけ差し込まれることを守る。
import { describe, expect, it } from 'vitest';
import {
  buildExhibitorAiConnectionMessage,
  buildExhibitorAiGuide,
} from './exhibitor-ai-guide';

describe('buildExhibitorAiGuide', () => {
  it('全エンドポイントと確認カードの規則を含む', () => {
    const guide = buildExhibitorAiGuide('https://example.com/');
    expect(guide).toContain('GET https://example.com/api/ai/v1/me');
    expect(guide).toContain('POST https://example.com/api/ai/v1/me/images');
    expect(guide).toContain('PATCH https://example.com/api/ai/v1/me/profile');
    expect(guide).toContain('POST https://example.com/api/ai/v1/me/coupons');
    expect(guide).toContain(
      'DELETE https://example.com/api/ai/v1/me/coupons/{couponId}',
    );
    expect(guide).toContain('confirmed: true');
    expect(guide).toContain('409');
    expect(guide).toContain('X-AI-Key');
    // 主催者向けの案内（自分専用キーの章として）も含む
    expect(guide).toContain('主催者へ');
  });
});

describe('buildExhibitorAiConnectionMessage', () => {
  it('ガイドURLとキーを差し込む', () => {
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(message).toContain(
      '- 接続ガイドのURL: https://example.com/api/ai/guide',
    );
    expect(message).toContain('- イベントID: event-1');
    expect(message).toContain(
      '- APIのベースURL（最初のアクセス先）: https://example.com/api/ai/v1/me',
    );
    expect(message).toContain(
      '- 自分専用キー: pte_event-1.key12345.secret-secret-secret',
    );
    expect(message).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(message).toContain('編集の進め方（基本形）');
  });

  it('キー無しではプレースホルダになる', () => {
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com',
      key: null,
    });
    expect(message).toContain('＜自分の画面で発行したキー＞');
  });

  it('連携URL形式では本文の頭に接続状態と現在の状態が入り、ベースURLは連携URL自体になる', () => {
    const connectUrl = 'https://example.com/ai-connect/TOKEN';
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com',
      eventId: 'event-1',
      key: 'pte_event-1.key12345.secret-secret-secret',
      connectUrl,
      currentState: ['出店者として接続しています（イベント「夏フェス」）'],
    });
    expect(message.startsWith('接続できています。')).toBe(true);
    expect(message).toContain('現在の状態:');
    expect(message).toContain(`- APIベースURL: ${connectUrl}`);
    expect(message).toContain(`まず GET ${connectUrl}/me`);
    expect(message).toContain(`${connectUrl}/summary`);
    expect(message).toContain(`${connectUrl}/setup-status`);
    expect(message).toContain('認証ヘッダーは不要です（URL自体が鍵です）');
    expect(message).toContain(
      'https://example.com/api/ai/v1/me に認証ヘッダー X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(message).toContain('最初に開いてから30分以内なら何度でも開けます');
  });

  it('ガイドの接続方法は連携URL形式とヘッダー形式の2形式を説明する', () => {
    const guide = buildExhibitorAiGuide('https://example.com');
    expect(guide).toContain('連携URL形式（基本）');
    expect(guide).toContain('ヘッダー形式');
    expect(guide).toContain('認証ヘッダーは不要です（URL自体が鍵です）');
    expect(guide).toContain('/summary・/setup-status でも同じ現状まとめ');
    expect(guide).toContain('lpMissing');
  });
});
