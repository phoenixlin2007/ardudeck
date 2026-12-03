import { useCallback, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useUpdateStore } from '../../stores/update-store';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdateBanner() {
  const { t } = useTranslation();
  const {
    currentVersion,
    status,
    canAutoUpdate,
    latestVersion,
    releaseName,
    downloadProgress,
    bytesDownloaded,
    totalBytes,
    dismissed,
    dismiss,
    downloadUpdate,
    installUpdate,
    openReleaseUrl,
  } = useUpdateStore();

  const isPromptVisible =
    !dismissed && (status === 'available' || status === 'downloaded');

  const handleConfirmUpdate = useCallback(() => {
    if (status === 'downloaded') {
      void installUpdate();
    } else if (status === 'available') {
      if (canAutoUpdate) {
        void downloadUpdate();
      } else {
        openReleaseUrl();
        dismiss();
      }
    }
  }, [status, canAutoUpdate, downloadUpdate, installUpdate, openReleaseUrl, dismiss]);

  // Keyboard shortcuts: Y / Enter to update, N / Escape to keep current version.
  useEffect(() => {
    if (!isPromptVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'y' || e.key === 'Enter') {
        e.preventDefault();
        handleConfirmUpdate();
      } else if (key === 'n' || e.key === 'Escape') {
        e.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPromptVisible, handleConfirmUpdate, dismiss]);

  if (status !== 'available' && status !== 'downloading' && status !== 'downloaded') {
    return null;
  }
  if (dismissed && status !== 'downloading') return null;

  const versionLabel = latestVersion
    ? (latestVersion.startsWith('v') ? latestVersion : `v${latestVersion}`)
    : t('layout:updateBanner.newVersion');
  const currentLabel = currentVersion
    ? (currentVersion.startsWith('v') ? currentVersion : `v${currentVersion}`)
    : '';
  const nameLabel = releaseName && releaseName !== versionLabel ? `: ${releaseName}` : '';

  // Available state — interactive Y / N prompt modal (works above standard UI & Touch Mode)
  if (status === 'available') {
    return (
      <div className="fixed inset-0 z-[2000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-surface-solid border border-blue-500/40 shadow-2xl p-5 flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-bold text-content">
                <Trans
                  i18nKey="layout:updateBanner.available"
                  values={{ version: versionLabel, name: '' }}
                  components={{ b: <span className="text-blue-400" /> }}
                />
              </div>
              {nameLabel && (
                <div className="text-xs text-content-secondary mt-0.5 truncate">
                  {releaseName}
                </div>
              )}
              {currentLabel && (
                <div className="mt-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-surface-raised text-xs font-mono text-content-secondary">
                  <span>{currentLabel}</span>
                  <span>→</span>
                  <span className="text-blue-400 font-semibold">{versionLabel}</span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={dismiss}
              className="flex-1 h-11 px-4 rounded-xl bg-surface-raised hover:bg-surface border border-subtle text-sm font-medium text-content transition-colors flex items-center justify-center gap-2"
            >
              <span>{t('common:dismiss')}</span>
              <kbd className="px-1.5 py-0.5 rounded bg-black/25 text-[11px] font-mono text-content-secondary">
                {/* i18n-exempt */}N
              </kbd>
            </button>
            <button
              type="button"
              onClick={handleConfirmUpdate}
              className="flex-1 h-11 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold shadow-lg shadow-blue-900/40 transition-colors flex items-center justify-center gap-2"
            >
              <span>{canAutoUpdate ? t('common:download') : t('layout:updateBanner.viewRelease')}</span>
              <kbd className="px-1.5 py-0.5 rounded bg-black/25 text-[11px] font-mono text-white/90">
                {/* i18n-exempt */}Y
              </kbd>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Downloading state — floating progress card (visible above standard UI & Touch Mode)
  if (status === 'downloading') {
    const progress = Math.round(downloadProgress);
    const bytesLabel = totalBytes > 0
      ? `${formatBytes(bytesDownloaded)} / ${formatBytes(totalBytes)}`
      : formatBytes(bytesDownloaded);

    return (
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[2000] w-[min(420px,calc(100vw-2rem))] rounded-2xl bg-surface-solid border border-blue-500/40 shadow-2xl px-4 py-3">
        <div className="flex items-center gap-3">
          <svg className="w-4 h-4 text-blue-400 flex-shrink-0 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span className="text-xs sm:text-sm text-content flex-1 truncate">
            <Trans
              i18nKey="layout:updateBanner.downloading"
              values={{ version: versionLabel }}
              components={{ b: <span className="font-medium text-blue-300" /> }}
            />
            <span className="text-content-secondary ml-2 text-xs">{bytesLabel}</span>
          </span>
          <span className="text-xs font-semibold text-blue-300 tabular-nums">{progress}%</span>
        </div>
        <div className="mt-2 h-1.5 bg-surface-inset rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-500 rounded-full transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      </div>
    );
  }

  // Downloaded state — ready to restart and install (Y / N shortcuts)
  return (
    <div className="fixed inset-0 z-[2000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-surface-solid border border-emerald-500/40 shadow-2xl p-5 flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <div className="text-sm font-semibold text-content flex-1">
            <Trans
              i18nKey="layout:updateBanner.ready"
              values={{ version: versionLabel }}
              components={{ b: <span className="text-emerald-400" /> }}
            />
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={dismiss}
            className="flex-1 h-11 px-4 rounded-xl bg-surface-raised hover:bg-surface border border-subtle text-sm font-medium text-content transition-colors flex items-center justify-center gap-2"
          >
            <span>{t('common:dismiss')}</span>
            <kbd className="px-1.5 py-0.5 rounded bg-black/25 text-[11px] font-mono text-content-secondary">
              {/* i18n-exempt */}N
            </kbd>
          </button>
          <button
            type="button"
            onClick={handleConfirmUpdate}
            className="flex-1 h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-lg shadow-emerald-900/40 transition-colors flex items-center justify-center gap-2"
          >
            <span>{t('layout:updateBanner.restartToUpdate')}</span>
            <kbd className="px-1.5 py-0.5 rounded bg-black/25 text-[11px] font-mono text-white/90">
              {/* i18n-exempt */}Y
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
