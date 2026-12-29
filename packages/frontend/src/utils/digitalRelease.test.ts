import { describe, expect, it } from 'vitest';
import { resolveDigitalRelease } from './digitalRelease.js';

describe('resolveDigitalRelease', () => {
  it('reads the inline object payload from the details endpoint on first view (the regression)', () => {
    const result = resolveDigitalRelease(
      { digitalRelease: { date: '2026-12-11', kind: 'digital', region: 'GB' } },
      null,
    );
    expect(result).toEqual({ date: '2026-12-11', kind: 'digital', region: 'GB' });
  });

  it('prefers the stored DB fields once the title has been hydrated', () => {
    const result = resolveDigitalRelease(
      { digitalRelease: { date: '2026-12-11', kind: 'digital', region: 'GB' } },
      { digitalReleaseDate: '2026-10-01', digitalReleaseKind: 'physical', digitalReleaseRegion: 'US' },
    );
    expect(result).toEqual({ date: '2026-10-01', kind: 'physical', region: 'US' });
  });

  it('still accepts a legacy inline date string', () => {
    expect(resolveDigitalRelease({ digitalRelease: '2026-12-11' }, { digitalReleaseDate: null }))
      .toEqual({ date: '2026-12-11', kind: null, region: null });
  });

  it('returns null instead of an unparseable date when the payload is missing or malformed', () => {
    expect(resolveDigitalRelease({ digitalRelease: null }, null)).toBeNull();
    expect(resolveDigitalRelease({ digitalRelease: { date: '' } }, null)).toBeNull();
    expect(resolveDigitalRelease({ digitalRelease: { date: 'not-a-date' } }, null)).toBeNull();
    expect(resolveDigitalRelease({}, { digitalReleaseDate: 'bogus', digitalReleaseKind: 'digital' })).toBeNull();
  });
});
