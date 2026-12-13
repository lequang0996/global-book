/**
 * Gói đăng ký qua Google Play Billing:
 *   premium_plus (base plan "monthly", 1 USD/tháng)  -> bỏ quảng cáo
 *   premium_pro  (base plan "monthly", 5 USD/tháng)  -> mọi quyền lợi Plus + tính năng Pro
 * Trạng thái gói được kiểm tra lại mỗi lần mở app (getPurchases) và lưu tạm trong cài đặt.
 */
import { signal } from '@preact/signals';
import { NativePurchases, PURCHASE_TYPE, type Product } from '@capgo/native-purchases';
import { PLAY_PRODUCTS, ADS_TEST } from './env';
import { isNative } from './platform';
import { patchSettings, settings, type Tier } from './settings';
import { applyTier, suppressAppOpen } from './ads';
import { verifiedSubs } from './guard';

export const products = signal<Record<'plus' | 'pro', Product | null>>({ plus: null, pro: null });
export const billingAvailable = signal(false);

function tierFrom(ids: string[]): Tier {
  if (ids.includes(PLAY_PRODUCTS.pro.id)) return 'pro';
  if (ids.includes(PLAY_PRODUCTS.plus.id)) return 'plus';
  return 'free';
}

async function setTier(t: Tier) {
  const changed = settings.value.tier !== t;
  patchSettings({ tier: t, tierCheckedAt: Date.now() });
  if (changed) await applyTier();
}

export async function initBilling(): Promise<void> {
  if (!isNative) {
    // bản web dev (npm run dev) dùng gói Pro để thử mọi tính năng; bản build web/app không có
    if (import.meta.env.DEV) await setTier('pro');
    return;
  }
  // bản APK thử (quảng cáo test, CI artifact globalbook-release-apk) luôn chạy gói Pro để thử mọi tính năng; bản AAB lên Play dùng gói thật
  if (ADS_TEST) {
    await setTier('pro');
    return;
  }
  try {
    const { isBillingSupported } = await NativePurchases.isBillingSupported();
    billingAvailable.value = isBillingSupported;
    if (!isBillingSupported) return;
    await refreshEntitlements();
    const { products: list } = await NativePurchases.getProducts({
      productIdentifiers: [PLAY_PRODUCTS.plus.id, PLAY_PRODUCTS.pro.id],
      productType: PURCHASE_TYPE.SUBS,
    });
    const find = (id: string) => list.find((p) => p.identifier === id || (p as any).planIdentifier === id || (p as any).productIdentifier === id) || null;
    products.value = { plus: find(PLAY_PRODUCTS.plus.id) || find(PLAY_PRODUCTS.plus.plan), pro: find(PLAY_PRODUCTS.pro.id) };
    NativePurchases.addListener('transactionUpdated', () => void refreshEntitlements());
  } catch {
    billingAvailable.value = false;
  }
}

export async function refreshEntitlements(): Promise<void> {
  try {
    const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.SUBS, onlyCurrentEntitlements: true });
    const active = purchases.filter((p) => p.isActive !== false && p.purchaseState !== 'PENDING' && (!p.expirationDate || Date.parse(p.expirationDate) > Date.now()));
    let ids = active.map((p) => p.productIdentifier);
    // chỉ tính giao dịch có chữ ký hợp lệ của Google Play (chống giả lập thanh toán); chưa cấu hình PLAY_LICENSE_KEY thì bỏ qua
    const ok = ids.length ? await verifiedSubs() : null;
    if (ok) ids = ids.filter((id) => ok.includes(id));
    await setTier(tierFrom(ids));
  } catch {
    /* giữ trạng thái đã lưu (offline) */
  }
}

export async function buy(which: 'plus' | 'pro'): Promise<'ok' | 'cancelled' | 'error'> {
  if (!isNative) return 'error';
  const p = PLAY_PRODUCTS[which];
  suppressAppOpen(10 * 60_000);
  try {
    const current = settings.value.tier;
    const extra: Record<string, unknown> = {};
    // nâng/hạ cấp giữa Plus và Pro
    if (current !== 'free' && current !== which) {
      const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.SUBS, onlyCurrentEntitlements: true });
      const old = purchases.find((x) => x.productIdentifier === PLAY_PRODUCTS[current].id);
      if (old?.purchaseToken) {
        extra.oldPurchaseToken = old.purchaseToken;
        extra.oldProductIdentifier = old.productIdentifier;
        extra.replacementMode = which === 'pro' ? 'CHARGE_PRORATED_PRICE' : 'DEFERRED';
      }
    }
    await NativePurchases.purchaseProduct({
      productIdentifier: p.id,
      planIdentifier: p.plan,
      productType: PURCHASE_TYPE.SUBS,
      autoAcknowledgePurchases: true,
      ...extra,
    });
    await refreshEntitlements();
    return 'ok';
  } catch (e) {
    const code = String((e as any)?.code || (e as Error)?.message || '');
    return /CANCEL/i.test(code) ? 'cancelled' : 'error';
  }
}

export async function restore(): Promise<Tier> {
  if (!isNative) return settings.value.tier;
  try {
    await NativePurchases.restorePurchases();
  } catch {
    /* bỏ qua */
  }
  await refreshEntitlements();
  return settings.value.tier;
}

export async function manage() {
  try {
    await NativePurchases.manageSubscriptions();
  } catch {
    /* bỏ qua */
  }
}
