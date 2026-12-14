/**
 * ArProjectionBanner — floating control pill shown in the MAIN window whenever
 * the 3D Sim World is projected fullscreen onto external AR glasses (XREAL).
 *
 * Lets the operator recenter head tracking, return to the normal 3D window,
 * or close AR fullscreen (and switch the glasses back to 2D) directly from
 * the primary screen (ROG Ally 7" touchscreen or MacBook main display) without
 * needing to move focus onto the external AR display.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceStore } from '../../stores/workspace-store';
import { sendXrealRemoteCommand, useXrealStore } from '../../stores/xreal-store';

export function ArProjectionBanner() {
  const { t } = useTranslation();
  const simWin = useWorkspaceStore((s) => s.windows['sim-world']);
  const headTrackMode = useXrealStore((s) => s.headTrackMode);
  const floatingScreen = useXrealStore((s) => s.floatingScreen);
  const toggleFixedView = useXrealStore((s) => s.toggleFixedView);
  const [closing, setClosing] = useState(false);

  const isArActive = simWin?.props?.arFullscreen === true;
  const isFixed = headTrackMode === 'fixed';
  if (!isArActive) return null;

  const toggleFloatingScreen = () => {
    sendXrealRemoteCommand(floatingScreen ? 'floating-off' : 'floating-on');
  };

  const handleFixedViewClick = () => {
    if (floatingScreen) {
      // In Floating Screen mode, re-anchor the virtual screen directly in front
      // of the current glasses orientation.
      sendXrealRemoteCommand('recenter');
    } else {
      toggleFixedView();
    }
  };

  const closeArWindow = async (reopenWindowed: boolean) => {
    setClosing(true);
    try {
      // Ask the AR fullscreen window to switch glasses back to 2D + disconnect WebHID + close
      sendXrealRemoteCommand('exit-2d');
      await new Promise((r) => setTimeout(r, 450));
      // Fallback force-close if the AR window did not close itself
      if (useWorkspaceStore.getState().windows['sim-world']) {
        await window.electronAPI?.closeDetachedWindow?.('sim-world');
      }
      await window.electronAPI?.focusMainWindow?.();
      if (reopenWindowed) {
        await new Promise((r) => setTimeout(r, 150));
        await window.electronAPI?.openDetachedWindow?.({
          componentId: 'sim-world',
          title: t('common:3dSimWorld'),
          initialBounds: { width: 1280, height: 800 },
        });
      }
    } finally {
      setClosing(false);
    }
  };

  return (
    <div className="pointer-events-auto fixed top-2 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-2 rounded-full border border-emerald-500/40 bg-slate-950/90 px-3 py-1.5 text-xs text-white shadow-2xl backdrop-blur-md">
      <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
      <span className="font-medium text-emerald-200">
        {t('sim:worldView.ar.bannerActive')}
      </span>
      <button
        type="button"
        onClick={toggleFloatingScreen}
        data-tip={t('sim:worldView.ar.floatingScreenTip')}
        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
          floatingScreen
            ? 'border-cyan-400/60 bg-cyan-500/30 text-cyan-100 hover:bg-cyan-500/40'
            : 'border-white/15 bg-white/10 text-white hover:bg-white/20'
        }`}
      >
        {floatingScreen ? t('sim:worldView.ar.floatingScreenActive') : t('sim:worldView.ar.floatingScreen')}
      </button>
      <button
        type="button"
        onClick={handleFixedViewClick}
        data-tip={floatingScreen ? t('sim:worldView.ar.anchorForwardTip') : t('sim:worldView.ar.fixedViewTip')}
        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
          floatingScreen
            ? 'border-sky-400/50 bg-sky-500/25 text-sky-100 hover:bg-sky-500/35'
            : isFixed
              ? 'border-amber-400/50 bg-amber-500/30 text-amber-100 hover:bg-amber-500/40'
              : 'border-white/15 bg-white/10 text-white hover:bg-white/20'
        }`}
      >
        {floatingScreen
          ? t('sim:worldView.ar.anchorForward')
          : isFixed
            ? t('sim:worldView.ar.fixedViewActive')
            : t('sim:worldView.ar.fixedView')}
      </button>
      <button
        type="button"
        disabled={isFixed && !floatingScreen}
        onClick={() => sendXrealRemoteCommand('recenter')}
        className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-white/20 disabled:opacity-40"
      >
        {t('sim:worldView.ar.recenter')}
      </button>
      <button
        type="button"
        disabled={closing}
        onClick={() => void closeArWindow(true)}
        className="rounded-full border border-sky-400/40 bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/30 disabled:opacity-50"
      >
        {t('sim:worldView.ar.returnWindowed')}
      </button>
      <button
        type="button"
        disabled={closing}
        onClick={() => void closeArWindow(false)}
        className="rounded-full border border-rose-400/40 bg-rose-500/25 px-2.5 py-0.5 text-[11px] font-medium text-rose-200 transition-colors hover:bg-rose-500/40 disabled:opacity-50"
      >
        {t('sim:worldView.ar.closeAndReturnMain')}
      </button>
    </div>
  );
}
