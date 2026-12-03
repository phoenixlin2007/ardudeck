import { describe, it, expect } from 'vitest';
import { compareVersions, isNewerVersion, normalizeVersionTag } from './updater-version';

describe('updater-version SemVer comparison', () => {
  it('strips leading v and compares release & prerelease tags accurately', () => {
    expect(normalizeVersionTag('v0.1.3-touch.2')).toBe('0.1.3-touch.2');
    expect(isNewerVersion('v0.1.3-touch.1', '0.1.2')).toBe(true);
    expect(isNewerVersion('v0.1.3-touch.2', 'v0.1.3-touch.1')).toBe(true);
    expect(isNewerVersion('v0.1.3-touch.10', 'v0.1.3-touch.2')).toBe(true);
    expect(isNewerVersion('v0.1.3', 'v0.1.3-touch.2')).toBe(true);
    expect(isNewerVersion('v0.1.3-touch.2', 'v0.1.3-touch.2')).toBe(false);
    expect(isNewerVersion('v0.1.2', 'v0.1.3-touch.2')).toBe(false);
    expect(compareVersions('0.1.3-touch.2', '0.1.3-3d.2')).toBeGreaterThan(0);
  });
});
