/**
 * Gói qua Google Play Billing:
 *   premium_plus (đăng ký, base plan "monthly", 1 USD/tháng)  -> bỏ quảng cáo
 *   premium_pro  (đăng ký, base plan "monthly", 5 USD/tháng)  -> mọi quyền lợi Plus + tính năng Pro
 *   premium_ultimate (mua một lần, 100 USD, sản phẩm trong ứng dụng không tiêu hao) -> mọi quyền lợi Pro, không giới hạn
 * Bản APK thử: đổi gói tuỳ ý ở trang Premium (`setTestTier`), mặc định Pro.
 * Trạng thái gói được kiểm tra lại mỗi lần mở app (getPurchases) và lưu tạm trong cài đặt.
 */
import { signal } from '@preact/signals';
import { NativePurchases, PURCHASE_TYPE, type Product } from '@capgo/native-purchases';
import { PLAY_PRODUCTS, PLAY_ONCE, ADS_TEST } from './env';
import { isNative } from './platform';
import { patchSettings, settings, type Tier } from './settings';
import { applyTier, suppressAppOpen } from './ads';
import { verifiedSubs } from './guard';

export const products = signal<Record<'plus' | 'pro' | 'ultimate', Product | null>>({ plus: null, pro: null, ultimate: null });
export const billingAvailable = signal(false);

function tierFrom(ids: string[]): Tier {
  if (ids.includes(PLAY_ONCE.ultimate.id)) return 'ultimate';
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
    if (import.meta.env.DEV) await setTier(testTier());
    return;
  }
  // bản APK (CI artifact globalbook-release-apk) giống hệt bản AAB, chỉ khác là mặc định gói Ultimate (không qua Google Play); bản AAB dùng gói thật
  if (ADS_TEST) {
    await setTier(testTier());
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
    let ultimate: Product | null = null;
    try {
      const once = await NativePurchases.getProducts({ productIdentifiers: [PLAY_ONCE.ultimate.id], productType: PURCHASE_TYPE.INAPP });
      ultimate = once.products.find((p) => p.identifier === PLAY_ONCE.ultimate.id) || once.products[0] || null;
    } catch {
      /* chưa tạo sản phẩm trên Play Console */
    }
    products.value = { plus: find(PLAY_PRODUCTS.plus.id) || find(PLAY_PRODUCTS.plus.plan), pro: find(PLAY_PRODUCTS.pro.id), ultimate };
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
    // gói mua một lần (Ultimate): không hết hạn
    try {
      const once = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.INAPP });
      for (const p of once.purchases) if (p.productIdentifier === PLAY_ONCE.ultimate.id && p.purchaseState !== 'PENDING') ids.push(p.productIdentifier);
    } catch {
      /* bỏ qua */
    }
    // chỉ tính giao dịch có chữ ký hợp lệ của Google Play (chống giả lập thanh toán); chưa cấu hình PLAY_LICENSE_KEY thì bỏ qua
    const ok = ids.length ? await verifiedSubs() : null;
    if (ok) ids = ids.filter((id) => ok.includes(id));
    await setTier(tierFrom(ids));
  } catch {
    /* giữ trạng thái đã lưu (offline) */
  }
}

export async function buy(which: 'plus' | 'pro' | 'ultimate'): Promise<'ok' | 'cancelled' | 'error'> {
  if (!isNative) return 'error';
  suppressAppOpen(10 * 60_000);
  if (which === 'ultimate') {
    try {
      await NativePurchases.purchaseProduct({
        productIdentifier: PLAY_ONCE.ultimate.id,
        productType: PURCHASE_TYPE.INAPP,
        isConsumable: false,
        autoAcknowledgePurchases: true,
      });
      await refreshEntitlements();
      return 'ok';
    } catch (e) {
      const code = String((e as any)?.code || (e as Error)?.message || '');
      return /CANCEL/i.test(code) ? 'cancelled' : 'error';
    }
  }
  const p = PLAY_PRODUCTS[which];
  try {
    const current = settings.value.tier;
    const extra: Record<string, unknown> = {};
    // nâng/hạ cấp giữa Plus và Pro
    if ((current === 'plus' || current === 'pro') && current !== which) {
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

// ---------------------------------------------------------------- bản APK thử: đổi gói tuỳ ý
const TEST_KEY = 'gb.testTier';
const TIERS: Tier[] = ['free', 'plus', 'pro', 'ultimate'];
/** Gói đang chọn của bản APK (mặc định Ultimate; bản cũ đã lưu Pro mặc định thì đổi một lần sang Ultimate). */
export function testTier(): Tier {
  if (!localStorage.getItem('gb.testTierV2')) {
    localStorage.setItem('gb.testTierV2', '1');
    localStorage.removeItem(TEST_KEY);
  }
  const v = localStorage.getItem(TEST_KEY) as Tier | null;
  return v && TIERS.includes(v) ? v : 'ultimate';
}
/** Bản APK thử (quảng cáo test) và bản web dev: chuyển gói ngay, không qua Google Play. */
export async function setTestTier(t: Tier) {
  if (!ADS_TEST && !import.meta.env.DEV) return;
  localStorage.setItem(TEST_KEY, t);
  await setTier(t);
}
