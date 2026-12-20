import { useCallback, useRef, useState } from 'react';
import { ChevronRight, Check, Loader2 } from 'lucide-react';

interface SlideToConfirmProps {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  loading?: boolean;
  loadingText?: string;
  variant?: 'emerald' | 'blue' | 'amber';
}

const TRACK_STYLES = {
  emerald: 'bg-emerald-950/80 border-emerald-500/40',
  blue: 'bg-sky-950/80 border-sky-500/40',
  amber: 'bg-amber-950/80 border-amber-500/40',
} as const;

const FILL_STYLES = {
  emerald: 'bg-emerald-500/25',
  blue: 'bg-sky-500/25',
  amber: 'bg-amber-500/25',
} as const;

const THUMB_STYLES = {
  emerald: 'bg-emerald-500 text-slate-950 shadow-emerald-500/40',
  blue: 'bg-sky-500 text-slate-950 shadow-sky-500/40',
  amber: 'bg-amber-400 text-slate-950 shadow-amber-500/40',
} as const;

export function SlideToConfirm({
  label,
  onConfirm,
  disabled = false,
  loading = false,
  loadingText,
  variant = 'emerald',
}: SlideToConfirmProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragX, setDragX] = useState(0);
  const [maxTravel, setMaxTravel] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [confirmedFlash, setConfirmedFlash] = useState(false);

  const THUMB_SIZE = 44;
  const PADDING = 4;

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled || loading || confirmedFlash) return;
      const track = trackRef.current;
      if (!track) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      e.preventDefault();
      e.stopPropagation();

      const trackWidth = track.clientWidth;
      const travel = Math.max(1, trackWidth - THUMB_SIZE - PADDING * 2);
      setMaxTravel(travel);

      const startX = e.clientX;
      const pointerId = e.pointerId;
      const el = e.currentTarget;
      let latestX = 0;

      try {
        el.setPointerCapture(pointerId);
      } catch {
        // Ignore synthetic event errors
      }
      setDragging(true);

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = Math.max(0, Math.min(travel, ev.clientX - startX));
        latestX = dx;
        setDragX(dx);
      };

      const finish = (ev: PointerEvent, commit: boolean) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        try {
          if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
        } catch {
          // Ignore
        }
        setDragging(false);

        if (commit && latestX >= travel * 0.82) {
          setDragX(travel);
          setConfirmedFlash(true);
          onConfirm();
          window.setTimeout(() => {
            setConfirmedFlash(false);
            setDragX(0);
          }, 900);
        } else {
          setDragX(0);
        }
      };

      const onUp = (ev: PointerEvent) => finish(ev, true);
      const onCancel = (ev: PointerEvent) => finish(ev, false);

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    },
    [disabled, loading, confirmedFlash, onConfirm],
  );

  const progress = Math.min(1, dragX / maxTravel);

  return (
    <div
      ref={trackRef}
      style={{ touchAction: 'none' }}
      className={`relative h-[52px] rounded-full border backdrop-blur-md overflow-hidden select-none flex items-center ${
        TRACK_STYLES[variant]
      } ${disabled ? 'opacity-50' : ''}`}
    >
      {/* Dynamic fill */}
      <div
        className={`absolute inset-y-0 left-0 ${FILL_STYLES[variant]} ${dragging ? '' : 'transition-all duration-200'}`}
        style={{ width: `${Math.max(0, dragX + THUMB_SIZE + PADDING * 2)}px` }}
      />

      {/* Centered prompt */}
      <div
        className="w-full text-center px-14 text-xs sm:text-sm font-semibold tracking-wide text-white/90 pointer-events-none truncate"
        style={{ opacity: loading ? 1 : Math.max(0.25, 1 - progress * 0.9) }}
      >
        {loading ? (loadingText ?? label) : label}
      </div>

      {/* Draggable thumb */}
      <div
        onPointerDown={handlePointerDown}
        style={{
          touchAction: 'none',
          transform: `translate3d(${PADDING + dragX}px, 0, 0)`,
        }}
        className={`absolute left-0 w-[44px] h-[44px] rounded-full flex items-center justify-center shadow-lg cursor-grab active:cursor-grabbing ${
          THUMB_STYLES[variant]
        } ${dragging ? '' : 'transition-transform duration-200'}`}
      >
        {loading ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : confirmedFlash ? (
          <Check className="w-5 h-5 stroke-[2.5]" />
        ) : (
          <ChevronRight className="w-6 h-6 stroke-[2.5]" />
        )}
      </div>
    </div>
  );
}
