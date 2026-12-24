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
      key: 'pte_event-1.key12345.secret-secret-secret',
    });
    expect(message).toContain('https://example.com/api/ai/guide');
    expect(message).toContain('https://example.com/api/ai/v1/me');
    expect(message).toContain(
      'X-AI-Key: pte_event-1.key12345.secret-secret-secret',
    );
    expect(message).toContain(
      '最初のアクセス先（ベースURL）にイベントIDは入っていません。イベントIDやURLを推測したり組み立て直したりせず、このベースURLをそのまま使ってください。ガイド中の {couponId} は、クーポン一覧を取得して得たIDに置き換えてください。',
    );
  });

  it('キー無しではプレースホルダになる', () => {
    const message = buildExhibitorAiConnectionMessage({
      origin: 'https://example.com',
      key: null,
    });
    expect(message).toContain('＜自分の画面で発行したキー＞');
  });
});
