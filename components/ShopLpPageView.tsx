// components/ShopLpPageView.tsx
// 出店者のLP風ページ（店舗スロット）の描画（初詣 #142 の店舗側移植）。
//
// スロット: キャッチコピー／こだわり3点／お品書き（最大12）／
// ストーリー／ギャラリー／出店情報。空の任意セクションは見出しごと
// 非表示にする（見出しだけの空セクションを出さない）。
// 主写真（imageUrl）はヒーローに出すが、無くても描画は成立する
// （主写真は公開ゲート外）。
//
// デザインは FES の色（深い青 × 生成り × エメラルド）に合わせ、
// 見出しは明朝系、スクロール連動モーションは LpReveal
// （prefers-reduced-motion 対応）。
'use client';

import type { Locale } from '@/lib/i18n';
import { uiText } from '@/lib/ui-text';
import type { ExhibitorLpPage } from '@/lib/event-lp-page';
import { LpReveal } from './LpReveal';

const NAVY = '#0b2a45';
const ACCENT = '#0e7fc4';
const EMERALD = '#19b8a6';
const PAPER = '#faf7f0';
const INK = '#0f2432';
const SERIF = '"Hiragino Mincho ProN", "Yu Mincho", "Noto Serif JP", serif';

function SectionHeading({ children }: { children: string }) {
  return (
    <h3
      style={{
        fontFamily: SERIF,
        fontSize: 19,
        fontWeight: 800,
        color: NAVY,
        margin: '0 0 12px',
        textAlign: 'center',
        letterSpacing: 1,
      }}
    >
      {children}
    </h3>
  );
}

function formatYen(value: number): string {
  return `¥${value.toLocaleString('ja-JP')}`;
}

export function ShopLpPageView({
  shopName,
  imageUrl,
  lpPage,
  locale,
}: {
  shopName: string;
  imageUrl: string | null;
  lpPage: ExhibitorLpPage;
  locale: Locale;
}) {
  const t = (key: Parameters<typeof uiText>[1]) => uiText(locale, key);
  const shop = lpPage.shop;
  const infoRows: Array<{ label: string; value: string }> = [
    { label: t('lpHoursLabel'), value: shop.shopInfo.hours },
    { label: t('lpLocationLabel'), value: shop.shopInfo.location },
    { label: t('lpAccessLabel'), value: shop.shopInfo.access },
    { label: t('lpPaymentLabel'), value: shop.shopInfo.payment },
    { label: t('lpPeriodLabel'), value: shop.shopInfo.period },
  ].filter((row) => row.value.trim() !== '');

  return (
    <div
      style={{
        backgroundColor: PAPER,
        borderRadius: 16,
        overflow: 'hidden',
        border: '1px solid rgba(11, 42, 69, 0.14)',
      }}
    >
      {/* ヒーロー: 主写真＋キャッチ＋店名 */}
      <div style={{ position: 'relative' }}>
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl}
            alt=""
            style={{
              width: '100%',
              height: 210,
              objectFit: 'cover',
              display: 'block',
            }}
          />
        ) : (
          <div
            aria-hidden="true"
            style={{
              height: 120,
              background: `linear-gradient(135deg, ${EMERALD}, ${ACCENT})`,
            }}
          />
        )}
        <div
          style={{
            padding: '18px 18px 6px',
            textAlign: 'center',
          }}
        >
          {lpPage.catchCopy.trim() !== '' && (
            <p
              style={{
                fontFamily: SERIF,
                fontSize: 21,
                fontWeight: 800,
                color: NAVY,
                lineHeight: 1.5,
                margin: 0,
              }}
            >
              {lpPage.catchCopy}
            </p>
          )}
          <p
            style={{
              fontSize: 13,
              fontWeight: 700,
              color: ACCENT,
              margin: '8px 0 0',
              letterSpacing: 1,
            }}
          >
            {shopName}
          </p>
        </div>
      </div>

      {/* こだわり3点 */}
      {shop.sellingPoints.length > 0 && (
        <LpReveal>
          <section style={{ padding: '18px 18px 4px' }}>
            <SectionHeading>{t('lpSellingPointsTitle')}</SectionHeading>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${Math.min(shop.sellingPoints.length, 3)}, 1fr)`,
                gap: 10,
              }}
            >
              {shop.sellingPoints.map((point, index) => (
                <div
                  key={index}
                  style={{
                    backgroundColor: '#ffffff',
                    borderRadius: 12,
                    padding: '12px 10px',
                    textAlign: 'center',
                    border: '1px solid rgba(11, 42, 69, 0.1)',
                  }}
                >
                  <p
                    style={{
                      fontFamily: SERIF,
                      fontSize: 14,
                      fontWeight: 800,
                      color: NAVY,
                      margin: 0,
                      lineHeight: 1.5,
                    }}
                  >
                    {point.title}
                  </p>
                  {point.text.trim() !== '' && (
                    <p
                      style={{
                        fontSize: 12,
                        color: '#475569',
                        margin: '6px 0 0',
                        lineHeight: 1.6,
                      }}
                    >
                      {point.text}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        </LpReveal>
      )}

      {/* お品書き */}
      {shop.menuItems.length > 0 && (
        <LpReveal>
          <section style={{ padding: '18px 18px 4px' }}>
            <SectionHeading>{t('lpMenuTitle')}</SectionHeading>
            <div style={{ display: 'grid', gap: 10 }}>
              {shop.menuItems.map((item, index) => (
                <div
                  key={index}
                  style={{
                    display: 'flex',
                    gap: 12,
                    backgroundColor: '#ffffff',
                    borderRadius: 12,
                    padding: 12,
                    border: '1px solid rgba(11, 42, 69, 0.1)',
                  }}
                >
                  {item.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.imageUrl}
                      alt=""
                      style={{
                        width: 72,
                        height: 72,
                        borderRadius: 10,
                        objectFit: 'cover',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p
                      style={{
                        fontSize: 14.5,
                        fontWeight: 800,
                        color: INK,
                        margin: 0,
                        lineHeight: 1.5,
                      }}
                    >
                      {item.name}
                      {item.badge.trim() !== '' && (
                        <span
                          style={{
                            marginLeft: 8,
                            padding: '2px 8px',
                            borderRadius: 999,
                            backgroundColor: EMERALD,
                            color: '#ffffff',
                            fontSize: 11,
                            fontWeight: 700,
                            verticalAlign: 'middle',
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                    </p>
                    {item.description.trim() !== '' && (
                      <p
                        style={{
                          fontSize: 12.5,
                          color: '#475569',
                          margin: '4px 0 0',
                          lineHeight: 1.6,
                        }}
                      >
                        {item.description}
                      </p>
                    )}
                    {item.price !== null && (
                      <p style={{ fontSize: 13.5, margin: '6px 0 0' }}>
                        {item.couponPrice !== null &&
                        item.couponPrice < item.price ? (
                          <>
                            <span
                              style={{
                                color: '#94a3b8',
                                textDecoration: 'line-through',
                                marginRight: 8,
                              }}
                            >
                              {formatYen(item.price)}
                            </span>
                            <span
                              style={{ color: NAVY, fontWeight: 800 }}
                            >
                              {formatYen(item.couponPrice)}
                            </span>
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: 11.5,
                                color: ACCENT,
                                fontWeight: 700,
                              }}
                            >
                              {t('lpCouponPriceLabel')}
                            </span>
                          </>
                        ) : (
                          <span style={{ color: NAVY, fontWeight: 800 }}>
                            {formatYen(item.price)}
                          </span>
                        )}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </LpReveal>
      )}

      {/* ストーリー */}
      {shop.story !== null && (
        <LpReveal>
          <section style={{ padding: '18px 18px 4px' }}>
            <SectionHeading>{t('lpStoryTitle')}</SectionHeading>
            {shop.story.quote.trim() !== '' && (
              <p
                style={{
                  fontFamily: SERIF,
                  fontSize: 16,
                  fontWeight: 700,
                  color: NAVY,
                  textAlign: 'center',
                  lineHeight: 1.7,
                  margin: '0 0 10px',
                }}
              >
                「{shop.story.quote}」
              </p>
            )}
            {shop.story.imageUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={shop.story.imageUrl}
                alt=""
                style={{
                  width: '100%',
                  height: 180,
                  objectFit: 'cover',
                  borderRadius: 12,
                  display: 'block',
                  marginBottom: 10,
                }}
              />
            )}
            {shop.story.body.trim() !== '' && (
              <p
                style={{
                  fontSize: 13.5,
                  color: '#334155',
                  lineHeight: 1.9,
                  margin: 0,
                  whiteSpace: 'pre-line',
                }}
              >
                {shop.story.body}
              </p>
            )}
            {shop.story.ownerName.trim() !== '' && (
              <p
                style={{
                  fontSize: 12.5,
                  color: '#475569',
                  textAlign: 'right',
                  margin: '8px 0 0',
                }}
              >
                {shop.story.ownerName}
              </p>
            )}
          </section>
        </LpReveal>
      )}

      {/* ギャラリー */}
      {shop.galleryImages.length > 0 && (
        <LpReveal>
          <section style={{ padding: '18px 18px 4px' }}>
            <SectionHeading>{t('lpGalleryTitle')}</SectionHeading>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 8,
              }}
            >
              {shop.galleryImages.map((url) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={url}
                  src={url}
                  alt=""
                  style={{
                    width: '100%',
                    height: 84,
                    objectFit: 'cover',
                    borderRadius: 10,
                    display: 'block',
                  }}
                />
              ))}
            </div>
          </section>
        </LpReveal>
      )}

      {/* 出店情報 */}
      {infoRows.length > 0 && (
        <LpReveal>
          <section style={{ padding: '18px 18px 20px' }}>
            <SectionHeading>{t('lpShopInfoTitle')}</SectionHeading>
            <dl
              style={{
                margin: 0,
                backgroundColor: '#ffffff',
                borderRadius: 12,
                border: '1px solid rgba(11, 42, 69, 0.1)',
                padding: '4px 14px',
              }}
            >
              {infoRows.map((row) => (
                <div
                  key={row.label}
                  style={{
                    display: 'flex',
                    gap: 12,
                    padding: '10px 0',
                    borderBottom: '1px solid rgba(11, 42, 69, 0.07)',
                  }}
                >
                  <dt
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: NAVY,
                      width: 84,
                      flexShrink: 0,
                    }}
                  >
                    {row.label}
                  </dt>
                  <dd
                    style={{
                      fontSize: 13,
                      color: '#334155',
                      margin: 0,
                      lineHeight: 1.6,
                    }}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </LpReveal>
      )}
    </div>
  );
}
