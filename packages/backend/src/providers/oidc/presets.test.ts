import { describe, expect, it } from 'vitest';
import { AUTHENTIK_PRESET, OIDC_PRESETS, POCKET_ID_PRESET } from './presets.js';

describe('OIDC presets', () => {
  it('registers Pocket ID and Authentik under their own ids and labels', () => {
    expect(OIDC_PRESETS.map((p) => p.id)).toEqual(['pocketid', 'authentik']);
    expect(POCKET_ID_PRESET.label).toBe('Pocket ID');
    expect(AUTHENTIK_PRESET.label).toBe('Authentik');
  });

  it('includes the groups scope by default for Authentik (admin group sync) and not for Pocket ID', () => {
    expect(AUTHENTIK_PRESET.defaultScopes.split(' ')).toContain('groups');
    expect(POCKET_ID_PRESET.defaultScopes.split(' ')).not.toContain('groups');
  });

  it('always includes openid in the default scopes', () => {
    for (const preset of OIDC_PRESETS) {
      expect(preset.defaultScopes.split(' ')).toContain('openid');
      expect(preset.issuerPlaceholder.startsWith('https://')).toBe(true);
    }
  });

  it('no longer carries a generic oidc preset', () => {
    expect(OIDC_PRESETS.some((p) => p.id === 'oidc')).toBe(false);
  });
});
