/**
 * SimArGlassesControl — toolbar button + compact settings popover for
 * XREAL Air 2 Pro AR glasses (3DoF WebHID / OpenTrack head tracking,
 * 3840x1080 Full-SBS / Half-SBS 3D stereo output, hardware 2D/3D switch,
 * and 1-click fullscreen projection to the external AR display).
 */

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ArDisplayInfo, SimHeadTrackMode, SimStereoMode } from '../../../shared/xreal-types';
import { pickExternalArDisplay } from '../../../shared/ar-display-select';
import type { XrealDisplayMode } from '../../ar/xreal-protocol';
import { isWebHidSupported } from '../../ar/xreal-webhid';
import { useXrealStore } from '../../stores/xreal-store';

export interface SimArGlassesControlProps {
  arFullscreen?: boolean;
  onEnsureFpv?: () => void;
  onExitFullscreen?: () => void;
  onOpenChange?: (open: boolean) => void;
}

export function SimArGlassesControl({
  arFullscreen = false,
  onEnsureFpv,
  onExitFullscreen,
  onOpenChange,
}: SimArGlassesControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [displays, setDisplays] = useState<ArDisplayInfo[]>([]);
  const [launching, setLaunching] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);

  const source = useXrealStore((s) => s.source);
  const connected = useXrealStore((s) => s.connected);
  const connecting = useXrealStore((s) => s.connecting);
  const deviceName = useXrealStore((s) => s.deviceName);
  const hasImu = useXrealStore((s) => s.hasImu);
  const hasMcu = useXrealStore((s) => s.hasMcu);
  const hardwareModeId = useXrealStore((s) => s.hardwareModeId);
  const sampleHz = useXrealStore((s) => s.sampleHz);
  const calibrated = useXrealStore((s) => s.calibrated);
  const error = useXrealStore((s) => s.error);
  const yawDeg = useXrealStore((s) => s.yawDeg);
  const pitchDeg = useXrealStore((s) => s.pitchDeg);
  const rollDeg = useXrealStore((s) => s.rollDeg);

  const stereoMode = useXrealStore((s) => s.stereoMode);
  const eyeSepM = useXrealStore((s) => s.eyeSepM);
  const headTrackMode = useXrealStore((s) => s.headTrackMode);
  const invertPitch = useXrealStore((s) => s.invertPitch);
  const invertYaw = useXrealStore((s) => s.invertYaw);
  const preferredDisplayId = useXrealStore((s) => s.preferredDisplayId);
  const preferredDisplayLabel = useXrealStore((s) => s.preferredDisplayLabel);

  const connectWebHid = useXrealStore((s) => s.connectWebHid);
  const startOpenTrack = useXrealStore((s) => s.startOpenTrack);
  const disconnect = useXrealStore((s) => s.disconnect);
  const recenter = useXrealStore((s) => s.recenter);
  const setGlassesDisplayMode = useXrealStore((s) => s.setGlassesDisplayMode);
  const setStereoMode = useXrealStore((s) => s.setStereoMode);
  const setEyeSepM = useXrealStore((s) => s.setEyeSepM);
  const setHeadTrackMode = useXrealStore((s) => s.setHeadTrackMode);
  const setInvertPitch = useXrealStore((s) => s.setInvertPitch);
  const setInvertYaw = useXrealStore((s) => s.setInvertYaw);
  const setPreferredDisplay = useXrealStore((s) => s.setPreferredDisplay);

  const webHidSupported = isWebHidSupported();

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      onOpenChange?.(next);
      return next;
    });
  };

  const closePopover = () => {
    setOpen(false);
    onOpenChange?.(false);
  };

  const refreshDisplays = async () => {
    try {
      const list = await window.electronAPI?.listDisplays?.();
      if (Array.isArray(list)) setDisplays(list);
      return list ?? [];
    } catch {
      return [];
    }
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const poll = () => {
      window.electronAPI?.listDisplays?.()
        .then((list) => {
          if (!cancelled && Array.isArray(list)) setDisplays(list);
        })
        .catch(() => undefined);
    };
    poll();
    // Refresh while popover is open so OS DisplayPort resolution changes
    // (1920x1080 <-> 3840x1080) appear immediately after switching modes.
    const timer = setInterval(poll, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open]);

  const handleSetGlassesDisplayMode = async (mode: XrealDisplayMode) => {
    await setGlassesDisplayMode(mode);
    setTimeout(() => void refreshDisplays(), 1500);
    setTimeout(() => void refreshDisplays(), 3200);
    setTimeout(() => void refreshDisplays(), 4800);
  };

  const handleConnectWebHid = async () => {
    await connectWebHid();
    onEnsureFpv?.();
  };

  const handleStartOpenTrack = async () => {
    await startOpenTrack(4242);
    onEnsureFpv?.();
  };

  const handleSelectStereoMode = async (mode: SimStereoMode) => {
    setStereoMode(mode);
    // When XREAL glasses are connected over WebHID, automatically switch their
    // hardware display mode too so selecting Full-SBS / Half-SBS / 2D immediately
    // puts the glasses into matching 3840x1080 3D / Half-SBS / 2D 1080p mode.
    if (source === 'webhid' && hasMcu) {
      const targetHw: XrealDisplayMode =
        mode === 'off' ? '2d-60' : mode === 'sbs-half' ? 'sbs-half-60' : 'sbs-full-60';
      const alreadySbsFull = hardwareModeId === 3 || hardwareModeId === 4 || hardwareModeId === 9;
      if (
        (mode === 'sbs-full' && alreadySbsFull) ||
        (mode === 'sbs-half' && hardwareModeId === 8) ||
        (mode === 'off' && (hardwareModeId === 1 || hardwareModeId === 10 || hardwareModeId === 11))
      ) {
        return;
      }
      await handleSetGlassesDisplayMode(targetHw);
    }
  };

  const handleProjectArDisplay = async () => {
    if (!window.electronAPI?.openArDisplay) return;
    setProjectError(null);
    setLaunching(true);
    try {
      const activeSource = source;
      // Respect the user's chosen stereo mode! If they selected 2D ('off'),
      // project in 2D rather than silently overriding back to Full-SBS.
      const targetStereo: SimStereoMode = stereoMode;
      if (activeSource === 'webhid' && hasMcu) {
        const alreadySbsFull = hardwareModeId === 3 || hardwareModeId === 4 || hardwareModeId === 9;
        const already2d = hardwareModeId === 1 || hardwareModeId === 10 || hardwareModeId === 11;
        let switched = false;
        if (targetStereo === 'sbs-full' && !alreadySbsFull) {
          await setGlassesDisplayMode('sbs-full-60');
          switched = true;
        } else if (targetStereo === 'sbs-half' && hardwareModeId !== 8) {
          await setGlassesDisplayMode('sbs-half-60');
          switched = true;
        } else if (targetStereo === 'off' && !already2d) {
          await setGlassesDisplayMode('2d-60');
          switched = true;
        }
        let latestDisplays = displays;
        if (switched) {
          // Wait until OS finishes DisplayPort EDID re-enumeration (up to 4.5s)
          const wantSbs = targetStereo === 'sbs-full';
          for (let attempt = 0; attempt < 11; attempt++) {
            await new Promise((r) => setTimeout(r, 400));
            const list = await refreshDisplays();
            latestDisplays = list;
            const matched = pickExternalArDisplay(list, {
              displayId: preferredDisplayId,
              displayLabel: preferredDisplayLabel,
            });
            if (matched && matched.isLikelyArSbs === wantSbs) break;
          }
        }
        // Always check live displays before launching so we never project onto the primary screen.
        latestDisplays = await refreshDisplays();
        const finalTarget = pickExternalArDisplay(latestDisplays, {
          displayId: preferredDisplayId,
          displayLabel: preferredDisplayLabel,
        });
        if (!finalTarget) {
          setProjectError('未偵測到外接 AR 眼鏡螢幕，已取消投放（請確認眼鏡已連接且系統設為延伸顯示器）'); // i18n-exempt
          return;
        }
        // Release local WebHID handle before spawning the AR fullscreen window so
        // Windows/macOS lets the new window open the XREAL HID interfaces immediately.
        if (activeSource === 'webhid') {
          await disconnect();
        }
        const res = await window.electronAPI.openArDisplay({
          displayId: finalTarget.id,
          stereoMode: targetStereo,
          cameraMode: 'fpv',
          headSource: activeSource,
          title: t('sim:worldView.ar.windowTitle'),
        });
        if (res?.error) {
          setProjectError(res.error);
          return;
        }
        closePopover();
        return;
      }
      // Non-MCU / OpenTrack path
      const latestDisplays = await refreshDisplays();
      const finalTarget = pickExternalArDisplay(latestDisplays, {
        displayId: preferredDisplayId,
        displayLabel: preferredDisplayLabel,
      });
      if (!finalTarget) {
        setProjectError('未偵測到外接 AR 眼鏡螢幕，已取消投放（請確認眼鏡已連接且系統設為延伸顯示器）'); // i18n-exempt
        return;
      }
      if (activeSource === 'webhid') {
        await disconnect();
      }
      const res = await window.electronAPI.openArDisplay({
        displayId: finalTarget.id,
        stereoMode: targetStereo,
        cameraMode: 'fpv',
        headSource: activeSource,
        title: t('sim:worldView.ar.windowTitle'),
      });
      if (res?.error) {
        setProjectError(res.error);
        return;
      }
      closePopover();
    } finally {
      setLaunching(false);
    }
  };

  const activeHighlight = connected || stereoMode !== 'off';
  const externalDisplays = displays.filter((d) => !d.isPrimary);
  const arDisplayMatch = pickExternalArDisplay(displays, {
    displayId: preferredDisplayId,
    displayLabel: preferredDisplayLabel,
  });
  const canProjectAr = arDisplayMatch != null;
  const selectedDisplayValue =
    preferredDisplayId != null && externalDisplays.some((d) => d.id === preferredDisplayId)
      ? String(preferredDisplayId)
      : 'auto';

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggleOpen}
        data-tip={t('sim:worldView.ar.buttonTip')}
        className={`flex items-center gap-1.5 rounded-lg border border-subtle px-2.5 py-1.5 text-xs font-medium shadow-lg transition-colors ${
          connected
            ? 'bg-emerald-600 text-white'
            : stereoMode !== 'off'
              ? 'bg-sky-600 text-white'
              : 'bg-surface-raised text-content-secondary hover:text-content'
        }`}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2 10h20" />
          <rect x="2" y="9" width="8" height="6" rx="2" />
          <rect x="14" y="9" width="8" height="6" rx="2" />
        </svg>
        <span>{t('sim:worldView.ar.button')}</span>
        {activeHighlight && (
          <span
            className={`inline-block h-1.5 w-1.5 rounded-full ${
              connected ? 'bg-emerald-200 animate-pulse' : 'bg-sky-200'
            }`}
          />
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={closePopover} />
          <div className="absolute right-0 top-9 z-40 w-72 rounded-xl border border-default bg-surface-solid p-3 text-xs text-content shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-content">{t('sim:worldView.ar.title')}</span>
              <button
                type="button"
                onClick={closePopover}
                className="text-content-tertiary hover:text-content"
                aria-label={t('common:close')}
              >
                ✕
              </button>
            </div>

            {/* 1. Head tracking connection */}
            <div className="mb-2.5 space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-content-tertiary">
                {t('sim:worldView.ar.headTracking')}
              </div>
              {!connected ? (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    disabled={connecting || !webHidSupported}
                    onClick={handleConnectWebHid}
                    className="w-full rounded-md bg-emerald-600 px-2.5 py-1.5 text-left text-xs font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {connecting
                      ? t('common:connecting')
                      : t('sim:worldView.ar.connectWebHid')}
                  </button>
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={handleStartOpenTrack}
                    className="w-full rounded-md border border-subtle bg-surface-raised px-2.5 py-1.5 text-left text-xs font-medium text-content-secondary transition-colors hover:text-content disabled:opacity-50"
                  >
                    {t('sim:worldView.ar.connectOpenTrack')}
                  </button>
                </div>
              ) : (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-emerald-300">
                      {deviceName}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-emerald-200 tabular-nums">
                      {/* i18n-exempt: frequency unit */}
                      {sampleHz} Hz
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-content-secondary tabular-nums">
                    <span>
                      {/* i18n-exempt: angle readout abbreviations */}
                      Y {yawDeg}° · P {pitchDeg}° · R {rollDeg}°
                    </span>
                    {source === 'webhid' && (
                      <span className="text-[10px] text-content-tertiary">
                        {/* i18n-exempt */}
                        IMU {hasImu ? '✓' : '✗'} · MCU {hasMcu ? '✓' : '✗'}
                      </span>
                    )}
                    {!calibrated && sampleHz > 0 && (
                      <span className="text-amber-300">{t('sim:worldView.ar.calibrating')}</span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={recenter}
                      className="flex-1 rounded bg-surface-raised px-2 py-1 text-[11px] font-medium text-content hover:bg-surface-overlay"
                    >
                      {t('sim:worldView.ar.recenter')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void disconnect()}
                      className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/25"
                    >
                      {t('sim:worldView.ar.disconnect')}
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300">
                  {error}
                </div>
              )}
            </div>

            {/* 2. Head-tracking comfort mode */}
            <div className="mb-2.5 border-t border-subtle pt-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-content-tertiary">
                {t('sim:worldView.ar.trackMode')}
              </div>
              <div className="flex overflow-hidden rounded-md border border-subtle">
                {(
                  [
                    { id: 'fixed', label: t('sim:worldView.ar.fixedView') },
                    { id: 'horizon-lock', label: t('sim:worldView.ar.horizonLock') },
                    { id: 'full-bank', label: t('sim:worldView.ar.fullBank') },
                  ] as Array<{ id: SimHeadTrackMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setHeadTrackMode(opt.id)}
                    className={`flex-1 px-1.5 py-1 text-[11px] font-medium transition-colors ${
                      headTrackMode === opt.id
                        ? opt.id === 'fixed'
                          ? 'bg-amber-600 text-white'
                          : 'bg-blue-600 text-white'
                        : 'bg-surface-raised text-content-secondary hover:text-content'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 flex items-center gap-3 text-[11px] text-content-secondary">
                <label className="flex cursor-pointer items-center gap-1.5 hover:text-content">
                  <input
                    type="checkbox"
                    checked={invertPitch}
                    onChange={(e) => setInvertPitch(e.target.checked)}
                    className="accent-blue-500"
                  />
                  {t('sim:worldView.ar.invertPitch')}
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 hover:text-content">
                  <input
                    type="checkbox"
                    checked={invertYaw}
                    onChange={(e) => setInvertYaw(e.target.checked)}
                    className="accent-blue-500"
                  />
                  {t('sim:worldView.ar.invertYaw')}
                </label>
              </div>
            </div>

            {/* 3. Stereo 3D output mode + eye separation slider */}
            <div className="mb-2.5 border-t border-subtle pt-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-content-tertiary">
                {t('sim:worldView.ar.stereoOutput')}
              </div>
              <div className="flex overflow-hidden rounded-md border border-subtle">
                {(
                  [
                    { id: 'off', label: t('sim:worldView.ar.stereoOff') },
                    { id: 'sbs-full', label: t('sim:worldView.ar.stereoFull') },
                    { id: 'sbs-half', label: t('sim:worldView.ar.stereoHalf') },
                  ] as Array<{ id: SimStereoMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void handleSelectStereoMode(opt.id)}
                    className={`flex-1 px-1.5 py-1 text-[11px] font-medium transition-colors ${
                      stereoMode === opt.id
                        ? 'bg-sky-600 text-white'
                        : 'bg-surface-raised text-content-secondary hover:text-content'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {stereoMode !== 'off' && (
                <div className="mt-2">
                  <div className="mb-0.5 flex items-center justify-between text-[11px] text-content-secondary">
                    <span>{t('sim:worldView.ar.stereoDepth')}</span>
                    <span className="font-mono tabular-nums text-content">
                      {eyeSepM.toFixed(2)} m
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.06}
                    max={1.5}
                    step={0.02}
                    value={eyeSepM}
                    onChange={(e) => setEyeSepM(parseFloat(e.target.value))}
                    className="w-full accent-sky-500"
                  />
                </div>
              )}
            </div>

            {/* 4. Hardware 2D / 3D MCU switch */}
            <div className="mb-2.5 border-t border-subtle pt-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-content-tertiary">
                {t('sim:worldView.ar.glassesMode')}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { mode: '2d-60', label: '2D 60Hz' }, // i18n-exempt
                    { mode: '2d-120', label: '2D 120Hz' }, // i18n-exempt
                    { mode: 'sbs-full-60', label: '3D 60Hz' }, // i18n-exempt
                    { mode: 'sbs-full-72', label: '3D 72Hz' }, // i18n-exempt
                  ] as Array<{ mode: XrealDisplayMode; label: string }>
                ).map((btn) => (
                  <button
                    key={btn.mode}
                    type="button"
                    disabled={source !== 'webhid'}
                    onClick={() => void handleSetGlassesDisplayMode(btn.mode)}
                    className="flex-1 rounded border border-subtle bg-surface-raised px-1.5 py-1 text-[11px] font-medium text-content-secondary transition-colors hover:text-content disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
              <div className="mt-1 text-[10px] leading-snug text-content-tertiary">
                {t('sim:worldView.ar.hardwareSwitchHint')}
              </div>
            </div>

            {/* 5. Target display selector + launch fullscreen on external AR display */}
            {!arFullscreen && (
              <div className="border-t border-subtle pt-2">
                {externalDisplays.length > 0 && (
                  <div className="mb-2">
                    <label
                      htmlFor="ar-target-display-select"
                      className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-content-tertiary"
                    >
                      {t('sim:worldView.ar.targetDisplayLabel')}
                    </label>
                    <select
                      id="ar-target-display-select"
                      value={selectedDisplayValue}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProjectError(null);
                        if (val === 'auto') {
                          setPreferredDisplay(null, null);
                        } else {
                          const id = Number(val);
                          const d = externalDisplays.find((item) => item.id === id);
                          setPreferredDisplay(Number.isFinite(id) ? id : null, d?.label ?? null);
                        }
                      }}
                      className="w-full rounded-md border border-subtle bg-surface-raised px-2 py-1 text-[11px] text-content focus:border-blue-500 focus:outline-none"
                    >
                      <option value="auto">{t('sim:worldView.ar.targetDisplayAuto')}</option>
                      {externalDisplays.map((d) => {
                        const physW = Math.round(d.bounds.width * (d.scaleFactor || 1));
                        const physH = Math.round(d.bounds.height * (d.scaleFactor || 1));
                        const tag = d.isLikelyArBrand || d.isLikelyArSbs ? ' [AR]' : '';
                        return (
                          <option key={d.id} value={String(d.id)}>
                            {d.label} ({physW}×{physH}){tag}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
                <button
                  type="button"
                  disabled={launching || !canProjectAr}
                  onClick={() => void handleProjectArDisplay()}
                  className="w-full rounded-md bg-blue-600 px-2.5 py-1.5 text-center text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('sim:worldView.ar.projectFullscreen')} ({stereoMode === 'off' ? t('sim:worldView.ar.stereoOff') : stereoMode === 'sbs-full' ? t('sim:worldView.ar.stereoFull') : t('sim:worldView.ar.stereoHalf')})
                </button>
                {arDisplayMatch ? (
                  <div className="mt-1 truncate text-[10px] text-content-tertiary">
                    {t('sim:worldView.ar.detectedDisplay', {
                      label: arDisplayMatch.label,
                      width: Math.round(arDisplayMatch.bounds.width * (arDisplayMatch.scaleFactor || 1)),
                      height: Math.round(arDisplayMatch.bounds.height * (arDisplayMatch.scaleFactor || 1)),
                    })}
                  </div>
                ) : (
                  <div className="mt-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10px] leading-snug text-amber-300">
                    {/* i18n-exempt */}
                    未偵測到外接 AR 眼鏡螢幕（請確認已連接且系統設為「延伸顯示器」，而非同步顯示）
                  </div>
                )}
                {projectError && (
                  <div className="mt-1.5 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[10px] leading-snug text-rose-300">
                    {projectError}
                  </div>
                )}
              </div>
            )}

            {arFullscreen && (
              <div className="border-t border-subtle pt-2">
                <button
                  type="button"
                  onClick={() => (onExitFullscreen ? onExitFullscreen() : window.close())}
                  className="w-full rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-center text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/25"
                >
                  {t('sim:worldView.ar.exitFullscreen')}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
