/** Đọc online: tính năng đang phát triển, tạm hiện trang thông báo. */
import { t } from '../i18n';
import { Icon } from './icons';
import { PageHeader } from './kit';

export function OnlinePage() {
  return (
    <div class="page">
      <div class="page-inner narrow">
        <PageHeader title={t('navOnline')} />
        <div class="empty">
          <div class="art">
            <Icon name="compass" size={40} />
          </div>
          <h3>{t('onlineSoonTitle')}</h3>
          <p>{t('onlineSoonSub')}</p>
        </div>
      </div>
    </div>
  );
}
