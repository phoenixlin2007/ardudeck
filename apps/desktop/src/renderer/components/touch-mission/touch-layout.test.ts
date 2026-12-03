import { describe, it, expect } from 'vitest';
import { classifyTouchLayout, fitBoundsPaddingForViewport } from './touch-layout';

describe('touch-layout responsive classification', () => {
  it('classifies iPhone and Android portrait screens as phone-portrait', () => {
    expect(classifyTouchLayout(375, 667)).toBe('phone-portrait'); // iPhone SE
    expect(classifyTouchLayout(393, 852)).toBe('phone-portrait'); // iPhone 15/16 Pro
    expect(classifyTouchLayout(430, 932)).toBe('phone-portrait'); // iPhone Pro Max
    expect(classifyTouchLayout(360, 800)).toBe('phone-portrait'); // Android compact
  });

  it('classifies iPhone and Android landscape screens as phone-landscape', () => {
    expect(classifyTouchLayout(852, 393)).toBe('phone-landscape');
    expect(classifyTouchLayout(800, 360)).toBe('phone-landscape');
    expect(classifyTouchLayout(932, 430)).toBe('phone-landscape');
  });

  it('classifies Steam Deck, ROG Ally, iPad, and MacBook as tablet-handheld', () => {
    expect(classifyTouchLayout(1280, 800)).toBe('tablet-handheld'); // Steam Deck
    expect(classifyTouchLayout(1280, 720)).toBe('tablet-handheld'); // ROG Ally @150%
    expect(classifyTouchLayout(1920, 1080)).toBe('tablet-handheld'); // ROG Ally @100%
    expect(classifyTouchLayout(768, 1024)).toBe('tablet-handheld'); // iPad portrait
    expect(classifyTouchLayout(1180, 820)).toBe('tablet-handheld'); // iPad Air landscape
    expect(classifyTouchLayout(1512, 982)).toBe('tablet-handheld'); // 14" MacBook Pro
  });

  it('returns viewport-appropriate fitBounds padding', () => {
    const portrait = fitBoundsPaddingForViewport(393, 852);
    const landscape = fitBoundsPaddingForViewport(852, 393);
    expect(portrait.bottom).toBeGreaterThan(landscape.bottom);
    expect(landscape.top).toBeLessThan(portrait.top);
  });
});
