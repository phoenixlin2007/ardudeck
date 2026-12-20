import { useEffect, useState } from 'react';

export type TouchLayoutMode = 'phone-portrait' | 'phone-landscape' | 'tablet-handheld';

export interface FitBoundsPadding {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Classify viewport into 3 ergonomic touch layouts:
 * - phone-portrait: iPhone / Android portrait (e.g. 360x800, 393x852, 430x932)
 * - phone-landscape: iPhone / Android landscape (e.g. 852x393, 800x360)
 * - tablet-handheld: Steam Deck (1280x800), ROG Ally (1280x720), iPad, 13"-16" MacBook
 */
export function classifyTouchLayout(width: number, height: number): TouchLayoutMode {
  if (height < 540) return 'phone-landscape';
  if (width < 640 && height >= width) return 'phone-portrait';
  return 'tablet-handheld';
}

export function fitBoundsPaddingForViewport(width: number, height: number): FitBoundsPadding {
  const mode = classifyTouchLayout(width, height);
  if (mode === 'phone-portrait') {
    return { top: 108, bottom: 250, left: 28, right: 68 };
  }
  if (mode === 'phone-landscape') {
    return { top: 68, bottom: 96, left: 68, right: 68 };
  }
  return { top: 96, bottom: 190, left: 90, right: 90 };
}

export function useTouchLayoutMode(): TouchLayoutMode {
  const readMode = (): TouchLayoutMode => {
    if (typeof window === 'undefined') return 'tablet-handheld';
    const w = window.visualViewport?.width ?? window.innerWidth;
    const h = window.visualViewport?.height ?? window.innerHeight;
    return classifyTouchLayout(w, h);
  };

  const [mode, setMode] = useState<TouchLayoutMode>(readMode);

  useEffect(() => {
    const update = () => setMode(readMode());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  return mode;
}
