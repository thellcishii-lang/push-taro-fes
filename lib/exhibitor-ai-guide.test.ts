// lib/exhibitor-ai-guide.test.ts
// 自分専用AIキー向けガイドと接続メッセージの組み立て。
// ガイドには全エンドポイントと確認カードの規則が入り、接続
// メッセージにはガイドURLとキーが1回だけ差し込まれることを守る。
import { describe, expect, it } from 'vitest';
import {
  buildExhibitorAiConnectDocument,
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
});


describe('buildExhibitorAiConnectDocument', () => {
  it('最初のアクセス先・キー・自分専用ガイド全文を返す', () => {
    const doc = buildExhibitorAiConnectDocument({
      origin: 'https://example.com/',
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(doc).toContain('https://example.com/api/ai/v1/me');
    expect(doc).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(doc).toContain('推測したり、URLを組み立て直したりせず');
    expect(doc).toContain('出店者の自分専用キーで接続した AI へ');
    // 主催者用ベースURLは出さない
    expect(doc).not.toContain('/api/ai/v1/events/');
  });
});
