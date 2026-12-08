/** In-App Update kiểu Flexible: tải bản mới ngầm, tải xong hiện thanh "Khởi động lại để cập nhật". */
import { signal } from '@preact/signals';
import { AppUpdate, AppUpdateAvailability, FlexibleUpdateInstallStatus } from '@capawesome/capacitor-app-update';
import { isNative } from './platform';

export const updateState = signal<'none' | 'downloading' | 'ready'>('none');
export const updateProgress = signal(0);

export async function checkFlexibleUpdate(): Promise<void> {
  if (!isNative) return;
  try {
    const info = await AppUpdate.getAppUpdateInfo();
    if (info.installStatus === FlexibleUpdateInstallStatus.DOWNLOADED) {
      updateState.value = 'ready';
      return;
    }
    if (info.updateAvailability !== AppUpdateAvailability.UPDATE_AVAILABLE || !info.flexibleUpdateAllowed) return;
    await AppUpdate.addListener('onFlexibleUpdateStateChange', (s) => {
      if (s.installStatus === FlexibleUpdateInstallStatus.DOWNLOADING) {
        updateState.value = 'downloading';
        if (s.totalBytesToDownload) updateProgress.value = (s.bytesDownloaded || 0) / s.totalBytesToDownload;
      } else if (s.installStatus === FlexibleUpdateInstallStatus.DOWNLOADED) updateState.value = 'ready';
      else if (s.installStatus === FlexibleUpdateInstallStatus.FAILED || s.installStatus === FlexibleUpdateInstallStatus.CANCELED) updateState.value = 'none';
    });
    await AppUpdate.startFlexibleUpdate();
  } catch {
    /* không có Play Store (bản cài tay) -> bỏ qua */
  }
}

export async function completeUpdate() {
  try {
    await AppUpdate.completeFlexibleUpdate();
  } catch {
    /* bỏ qua */
  }
}
