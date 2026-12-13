import { constants as cryptoConstants, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';

/**
 * Pure helpers behind the generic OIDC provider: issuer normalisation, discovery URLs, claim
 * extraction and ID-token verification. No Fastify, no Prisma — so they can be unit-tested
 * against generated keys without a database or a live identity provider.
 */

/** Subset of the OpenID Provider Metadata we rely on. */
export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
  scopes_supported?: string[];
  response_types_supported?: string[];
  code_challenge_methods_supported?: string[];
}

export interface OidcJwks {
  keys: JsonWebKey[];
}

export interface VerifyIdTokenOptions {
  /** Canonical issuer from the discovery document (`doc.issuer`), not the admin-entered URL. */
  issuer: string;
  clientId: string;
  /** The nonce sent on the authorize request; tokens must echo it back. */
  nonce?: string;
  jwks: OidcJwks;
  /** Unix seconds; injectable for tests. */
  now?: number;
  /** Permitted clock skew in seconds. */
  skew?: number;
}

/** Algorithms we accept. Symmetric (`HS*`) and `none` are refused: the client secret must never
 *  double as a token-signing key, and an unsigned token proves nothing. */
const ALGORITHMS: Record<string, { hash: string; ec?: boolean; pss?: boolean }> = {
  RS256: { hash: 'sha256' },
  RS384: { hash: 'sha384' },
  RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', pss: true },
  PS384: { hash: 'sha384', pss: true },
  PS512: { hash: 'sha512', pss: true },
  ES256: { hash: 'sha256', ec: true },
  ES384: { hash: 'sha384', ec: true },
  ES512: { hash: 'sha512', ec: true },
};

/**
 * Normalise an admin-entered issuer to the form used to build discovery URLs: trimmed, no
 * trailing slash. Returns null when the value is not an absolute http(s) URL, so the caller can
 * surface a clean configuration error instead of a fetch blowing up later.
 */
export function normalizeIssuer(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/\/+$/, '');
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Discovery documents live at `<issuer>/.well-known/openid-configuration` (OIDC Discovery 1.0).
 * RFC 8414 also allows the well-known segment before the issuer path, which some deployments
 * serve instead; a 404 on the first is retried against the second.
 */
export function discoveryUrls(issuer: string): string[] {
  const base = normalizeIssuer(issuer);
  if (!base) return [];
  const primary = `${base}/.well-known/openid-configuration`;
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, '');
  const fallback = `${url.origin}/.well-known/openid-configuration${path}`;
  return primary === fallback ? [primary] : [primary, fallback];
}

/** Choose how to authenticate at the token endpoint. Basic is the spec default; post is the
 *  fallback for providers that only advertise it (PocketID and Authentik accept both). */
export function pickTokenAuthMethod(methods: string[] | null | undefined): 'basic' | 'post' {
  if (Array.isArray(methods)) {
    if (methods.includes('client_secret_basic')) return 'basic';
    if (methods.includes('client_secret_post')) return 'post';
  }
  return 'basic';
}

/** First non-empty string claim among `names`. */
export function claimString(claims: Record<string, unknown>, ...names: string[]): string | null {
  for (const name of names) {
    const value = claims[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Groups from a claim, supporting the shapes identity providers actually emit: an array of
 * strings, a single space/comma-separated string, or an array of objects with a `name`/`value`.
 * Returns null when the claim is absent entirely — distinct from an empty list, because a missing
 * claim must not be read as "left every group" and silently demote admins.
 */
export function groupsFromClaims(claims: Record<string, unknown>, claim: string): string[] | null {
  if (!(claim in claims)) return null;
  const raw = claims[claim];
  if (raw == null) return null;
  if (typeof raw === 'string') {
    return raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  }
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
    else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      const name = typeof record.name === 'string' ? record.name : record.value;
      if (typeof name === 'string' && name.trim()) out.push(name.trim());
    }
  }
  return out;
}

/** Avatar URLs are only accepted over https — LeMedia proxies them server-side, and a plain-http
 *  URL would be refused (or mixed-content blocked) anyway. */
export function avatarFromClaims(claims: Record<string, unknown>): string | null {
  const picture = claimString(claims, 'picture');
  return picture && /^https:\/\//i.test(picture) ? picture : null;
}

function decodeSegment(segment: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (!parsed || typeof parsed !== 'object') throw new Error('OIDC token segment is not an object');
  return parsed as Record<string, unknown>;
}

/**
 * Verify an ID token against the provider's JWKS and standard claims. Throws on anything wrong;
 * returns the verified claims on success.
 *
 * Signature first (with the advertised key), then `iss`, `aud` membership, `exp`/`iat` within
 * skew, and the nonce. The token is only ever accepted from the token endpoint over TLS, but the
 * signature check is what makes the claims trustworthy if that response is ever tampered with in
 * transit or by a compromised proxy.
 */
export function verifyIdToken(token: string, opts: VerifyIdTokenOptions): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('OIDC id_token is malformed');

  const header = decodeSegment(parts[0]);
  const alg = typeof header.alg === 'string' ? header.alg : '';
  const spec = ALGORITHMS[alg];
  if (!spec) throw new Error(`OIDC id_token uses an unsupported algorithm (${alg || 'none'})`);

  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const jwk = (kid ? opts.jwks.keys.find((k) => k.kid === kid) : undefined)
    ?? (opts.jwks.keys.length === 1 ? opts.jwks.keys[0] : undefined);
  if (!jwk) throw new Error('OIDC id_token signing key is not in the provider JWKS');

  let key;
  try {
    key = createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    throw new Error('OIDC id_token signing key is not a usable public key');
  }

  const data = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const signature = Buffer.from(parts[2], 'base64url');
  const options = spec.pss
    ? { key, padding: cryptoConstants.RSA_PKCS1_PSS_PADDING, saltLength: cryptoConstants.RSA_PSS_SALTLEN_DIGEST }
    : spec.ec
      ? { key, dsaEncoding: 'ieee-p1363' as const }
      : key;
  if (!cryptoVerify(spec.hash, data, options, signature)) {
    throw new Error('OIDC id_token signature is invalid');
  }

  const claims = decodeSegment(parts[1]);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const skew = opts.skew ?? 60;

  if (claims.iss !== opts.issuer) throw new Error('OIDC id_token issuer does not match the discovery document');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.clientId)) throw new Error('OIDC id_token audience does not include this client');
  if (typeof claims.exp !== 'number' || claims.exp < now - skew) throw new Error('OIDC id_token has expired');
  if (typeof claims.iat === 'number' && claims.iat > now + skew) throw new Error('OIDC id_token was issued in the future');
  if (opts.nonce !== undefined && claims.nonce !== opts.nonce) throw new Error('OIDC id_token nonce does not match the request');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('OIDC id_token has no subject');

  return claims;
}
