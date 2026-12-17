/**
 * Huy hiệu gói Premium trên thanh trên (thư viện, màn chọn chế độ đọc): người đã mua gói luôn thấy mình đang dùng Plus / Pro.
 * Pro: vàng ánh kim, có vệt sáng lướt qua; Plus: xanh đêm viền bạc. Gói miễn phí không hiện gì. Bấm mở trang Premium.
 */
import { settings } from '../core/settings';
import { go } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';

export function TierBadge({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const tier = settings.value.tier;
  if (tier === 'free') return null;
  return (
    <button
      class={`tier-badge ${tier} ${size}`}
      onClick={(e) => (e.stopPropagation(), go({ name: 'premium' }))}
      aria-label={t(tier === 'ultimate' ? 'tierBadgeUlt' : tier === 'pro' ? 'tierBadgePro' : 'tierBadgePlus')}
      title={t(tier === 'ultimate' ? 'tierBadgeUlt' : tier === 'pro' ? 'tierBadgePro' : 'tierBadgePlus')}
    >
      <span class="tb-ic">
        <Icon name={tier === 'ultimate' ? 'bolt' : 'crown'} size={size === 'sm' ? 12 : 14} stroke={2.2} />
      </span>
      <span class="tb-tx">{tier === 'ultimate' ? 'ULTIMATE' : tier === 'pro' ? 'PRO' : 'PLUS'}</span>
    </button>
  );
}
