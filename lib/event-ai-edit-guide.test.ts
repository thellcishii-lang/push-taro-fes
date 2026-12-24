// lib/event-ai-edit-guide.test.ts
// 主催者のAI編集ガイドと接続メッセージ:
// - 全エンドポイントと確認カードの規則が入る
// - 人間専用（契約・支払い・Stripe設定）を明記する
// - 出店者の自分専用キーへの案内章を含む
// - 接続メッセージにはガイドURL・イベントID・キーが差し込まれる
import { describe, expect, it } from 'vitest';
import {
  aiEditEndpoints,
  buildAiConnectDocument,
  buildAiEditConnectionMessage,
  buildAiEditGuide,
} from './event-ai-edit-guide';

describe('aiEditEndpoints', () => {
  it('origin の末尾スラッシュを落とし、実イベントIDはURLエンコードする', () => {
    const ep = aiEditEndpoints('https://example.com/', 'event 1');
    expect(ep.summary).toBe(
      'https://example.com/api/ai/v1/events/event%201',
    );
    expect(ep.eventSettings).toBe(
      'https://example.com/api/ai/v1/events/event%201/event-settings',
    );
    expect(ep.timetableNotify).toBe(
      'https://example.com/api/ai/v1/events/event%201/timetable/{entryId}/notify',
    );
  });

  it('ガイド用の {eventId} プレースホルダはそのまま残す', () => {
    const ep = aiEditEndpoints('https://example.com', '{eventId}');
    expect(ep.summary).toBe(
      'https://example.com/api/ai/v1/events/{eventId}',
    );
  });
});

describe('buildAiEditGuide', () => {
  const guide = buildAiEditGuide('https://example.com/');

  it('全エンドポイントを含む', () => {
    const base = 'https://example.com/api/ai/v1/events/{eventId}';
    for (const path of [
      `GET ${base}`,
      `GET ${base}/setup-status`,
      `GET / PUT ${base}/event-settings`,
      `GET / PUT ${base}/visitor-settings`,
      `GET / PUT ${base}/chat-settings`,
      `POST ${base}/images`,
      `GET / POST ${base}/push`,
      `POST ${base}/push/send`,
      `DELETE ${base}/push/{campaignId}`,
      `GET / POST ${base}/exhibitors`,
      `GET / PATCH / DELETE ${base}/exhibitors/{exhibitorId}`,
      `GET / POST ${base}/coupons`,
      `PUT / DELETE ${base}/coupons/{couponId}`,
      `GET / POST / PUT ${base}/channels`,
      `PUT / DELETE ${base}/channels/{channelId}`,
      `GET / POST ${base}/timetable`,
      `PATCH / DELETE ${base}/timetable/{entryId}`,
      `POST ${base}/timetable/{entryId}/notify`,
      `GET ${base}/chat/threads`,
      `GET ${base}/chat/threads/{threadId}`,
      `POST ${base}/chat/threads/{threadId}/reply`,
    ]) {
      expect(guide).toContain(path);
    }
  });

  it('キー分離と確認カードの規則を含む', () => {
    expect(guide).toContain('X-AI-Key');
    expect(guide).toContain('pta_');
    expect(guide).toContain('ptc_');
    expect(guide).toContain('pte_');
    expect(guide).toContain('confirmed: true');
    expect(guide).toContain('confirmationRequired: true');
    expect(guide).toContain('409');
    expect(guide).toContain('429');
  });

  it('人間専用の操作とFES固有の制約を明記する', () => {
    expect(guide).toContain('契約・オプションの申込・変更・解約・支払い');
    expect(guide).toContain('会場マップの編集も管理画面だけです');
    expect(guide).toContain('購読者上限とクーポン上限は契約枠');
    expect(guide).toContain('終了（ended）への変更はできません');
    expect(guide).toContain('FES のクーポンは作成したその場で来場者に公開されます');
    expect(guide).toContain('編集しても変更通知プッシュは自動では送られません');
    expect(guide).toContain('channelId');
    expect(guide).toContain('billing_option_required');
  });

  it('表示名の提案作法と出店者の自分専用キー案内を含む', () => {
    expect(guide).toContain('はじめの進め方（ガイド付きセットアップ）');
    expect(guide).toContain('主催者の仕事は「AIの質問に答えること」と「画像を渡すこと」だけ');
    expect(guide).toContain('コンシェルジュとして、先に用意して見せてください');
    expect(guide).toContain('表示名を変更しますか');
    expect(guide).toContain('同意なしに勝手に変えないでください');
    expect(guide).toContain('出店者の自分専用キーについて');
    expect(guide).toContain('https://example.com/api/ai/guide');
  });
});

describe('buildAiEditConnectionMessage', () => {
  it('ガイドURL・イベントID・最初のアクセス先・キーを差し込む', () => {
    const message = buildAiEditConnectionMessage({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pta_key12345.secret-secret-secret',
    });
    expect(message).toContain(
      '- 接続ガイドのURL: https://example.com/ai-edit-guide',
    );
    expect(message).toContain('- イベントID: event-1');
    expect(message).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(message).toContain(
      '- セットアップ状況（最初に取得するURL）: https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(message).toContain('- AI編集キー: pta_key12345.secret-secret-secret');
    expect(message).toContain('X-AI-Key: pta_key12345.secret-secret-secret');
    expect(message).toContain(
      'APIのベースURLには私のイベントIDが入っています。ガイド中の {eventId} はこのベースURLのイベントID部分です。イベントIDやURLを推測したり組み立て直したりせず、このベースURLをそのまま使ってください。',
    );
    expect(message).toContain('はじめの進め方（ガイド付きセットアップ）');
  });

  it('キー無しではプレースホルダになる', () => {
    const message = buildAiEditConnectionMessage({
      origin: 'https://example.com',
      eventId: 'event-1',
      key: null,
    });
    expect(message).toContain('＜管理画面で発行したキー＞');
  });
});


describe('buildAiConnectDocument', () => {
  it('実イベントID入りのベースURL・キー・ガイド全文（実ID置換済み）を返す', () => {
    const doc = buildAiConnectDocument({
      origin: 'https://example.com/',
      eventId: 'event-1',
      key: 'pta_key12345.secret-secret-secret',
    });
    expect(doc).toContain(
      '- APIのベースURL: https://example.com/api/ai/v1/events/event-1',
    );
    expect(doc).toContain(
      'https://example.com/api/ai/v1/events/event-1/setup-status',
    );
    expect(doc).toContain('X-AI-Key: pta_key12345.secret-secret-secret');
    expect(doc).toContain(
      'ベースURLには私のイベントIDが入っています。ガイド中の {eventId} はこのベースURLのイベントID部分です（下のガイドでは既に実IDに置き換え済みです）。イベントIDやURLを推測したり組み立て直したりせず、このベースURLをそのまま使ってください。',
    );
    expect(doc).toContain('はじめの進め方（ガイド付きセットアップ）');
    expect(doc).not.toContain('/api/ai/v1/events/{eventId}');
  });
});
