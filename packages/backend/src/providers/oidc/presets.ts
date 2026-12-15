/**
 * Branded presets for the OIDC provider factory. Both presets share the same flow and config
 * schema — only the labels, placeholders and default scopes differ — so anything that speaks
 * OpenID Connect works under either name if the admin pastes its issuer.
 */
export interface OidcPreset {
  /** Provider id: settings row, linked-account key and route segment (`/api/auth/<id>/…`). */
  id: string;
  /** Shown in Admin → Authentication and on the login button ("Continue with …"). */
  label: string;
  issuerPlaceholder: string;
  issuerHelp: string;
  /** Scopes used when the admin leaves the field empty. */
  defaultScopes: string;
}

export const POCKET_ID_PRESET: OidcPreset = {
  id: 'pocketid',
  label: 'Pocket ID',
  issuerPlaceholder: 'https://id.example.com',
  issuerHelp: 'Your Pocket ID instance URL. The issuer is the site root, not a client URL.',
  defaultScopes: 'openid email profile',
};

export const AUTHENTIK_PRESET: OidcPreset = {
  id: 'authentik',
  label: 'Authentik',
  issuerPlaceholder: 'https://auth.example.com/application/o/lemedia/',
  issuerHelp: 'The Authentik application\'s provider URL, including the /application/o/<slug>/ path. The groups scope is included by default for admin group sync.',
  defaultScopes: 'openid email profile groups',
};

export const OIDC_PRESETS: readonly OidcPreset[] = [POCKET_ID_PRESET, AUTHENTIK_PRESET];
