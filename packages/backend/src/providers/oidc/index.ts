import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AuthHelpers, AuthProvider, Provider } from '../types.js';
import { getProviderConfig, isProviderEnabled } from '../authSettings.js';
import { resolveOAuthCallbackUrl } from '../../utils/publicUrl.js';
import { withRetry } from '../../utils/fetchWithRetry.js';
import { setAuthCookie } from '../../utils/authCookie.js';
import { verifyTurnstileToken } from '../../utils/turnstile.js';
import { logEvent } from '../../utils/logEvent.js';
import { prisma } from '../../utils/prisma.js';
import {
  avatarFromClaims,
  claimString,
  discoveryUrls,
  groupsFromClaims,
  normalizeIssuer,
  pickTokenAuthMethod,
  verifyIdToken,
  type OidcDiscovery,
  type OidcJwks,
} from './core.js';
import { AUTHENTIK_PRESET, POCKET_ID_PRESET, type OidcPreset } from './presets.js';

/**
 * OpenID Connect sign-in, parameterised over a branded preset (Pocket ID, Authentik).
 *
 * Each preset gets its own settings row, linked-account provider key and route segment, so an
 * install can offer both buttons at once. Everything else is identical: discovery from the
 * issuer URL, authorization-code flow with PKCE, ID-token verification against the provider's
 * JWKS, then the same `findOrCreateUser` path as every other provider. Any standards-compliant
 * provider works under either preset — Pocket ID and Authentik simply come pre-branded.
 */

const STATE_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 60 * 60 * 1000;
const DEFAULT_GROUPS_CLAIM = 'groups';

interface OidcConfig {
  issuer?: unknown;
  clientId?: unknown;
  clientSecret?: unknown;
  displayName?: unknown;
  scopes?: unknown;
  allowSignup?: unknown;
  groupsClaim?: unknown;
  adminGroup?: unknown;
  autoRedirect?: unknown;
}

interface ResolvedConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  groupsClaim: string;
  adminGroup: string | null;
}

interface PendingState {
  intent: 'login' | 'link';
  userId?: number;
  nonce: string;
  verifier: string;
  createdAt: number;
}

// Discovery and JWKS documents depend only on the issuer URL, so both presets share the caches.
const discoveryCache = new Map<string, { doc: OidcDiscovery; at: number }>();
const jwksCache = new Map<string, { jwks: OidcJwks; at: number }>();

function fail(scope: string, reason: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  logEvent('warn', 'Auth', `${scope} ${reason}: ${message}`);
}

async function getDiscovery(issuer: string, force = false): Promise<OidcDiscovery> {
  const cached = discoveryCache.get(issuer);
  if (!force && cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;

  let lastError: unknown = null;
  for (const url of discoveryUrls(issuer)) {
    try {
      const res = await withRetry(async () => {
        const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        if (r.status >= 500) throw Object.assign(new Error(`discovery ${r.status}`), { response: { status: r.status } });
        return r;
      }, { label: 'OIDCDiscovery' });
      if (!res.ok) {
        lastError = new Error(`${url} answered ${res.status}`);
        continue;
      }
      const doc = (await res.json()) as OidcDiscovery;
      if (!doc?.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
        lastError = new Error(`${url} is not an OpenID discovery document`);
        continue;
      }
      discoveryCache.set(issuer, { doc, at: Date.now() });
      return doc;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`discovery failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

async function getJwks(uri: string, force = false): Promise<OidcJwks> {
  const cached = jwksCache.get(uri);
  if (!force && cached && Date.now() - cached.at < JWKS_TTL_MS) return cached.jwks;
  const res = await withRetry(async () => {
    const r = await fetch(uri, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (r.status >= 500) throw Object.assign(new Error(`jwks ${r.status}`), { response: { status: r.status } });
    return r;
  }, { label: 'OIDCJwks' });
  if (!res.ok) throw new Error(`JWKS endpoint answered ${res.status}`);
  const jwks = (await res.json()) as OidcJwks;
  if (!Array.isArray(jwks?.keys) || jwks.keys.length === 0) throw new Error('JWKS document has no keys');
  jwksCache.set(uri, { jwks, at: Date.now() });
  return jwks;
}

interface TokenResponse {
  id_token?: string;
  access_token?: string;
  token_type?: string;
}

async function exchangeCode(
  doc: OidcDiscovery,
  cfg: ResolvedConfig,
  code: string,
  redirectUri: string,
  verifier: string,
): Promise<TokenResponse> {
  const method = pickTokenAuthMethod(doc.token_endpoint_auth_methods_supported);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    code_verifier: verifier,
  });
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  if (method === 'basic') {
    body.delete('client_id');
    headers.Authorization = `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64')}`;
  } else {
    body.set('client_secret', cfg.clientSecret);
  }

  const res = await withRetry(async () => {
    const r = await fetch(doc.token_endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status >= 500) throw Object.assign(new Error(`token ${r.status}`), { response: { status: r.status } });
    return r;
  }, { label: 'OIDCToken' });

  if (!res.ok) {
    // The body can carry `error`/`error_description`; it never contains the client secret.
    const detail = await res.text().catch(() => '');
    throw new Error(`token endpoint answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  return (await res.json()) as TokenResponse;
}

async function fetchUserInfo(doc: OidcDiscovery, accessToken: string | undefined, scope: string): Promise<Record<string, unknown> | null> {
  if (!doc.userinfo_endpoint || !accessToken) return null;
  try {
    const res = await withRetry(async () => {
      const r = await fetch(doc.userinfo_endpoint!, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (r.status >= 500) throw Object.assign(new Error(`userinfo ${r.status}`), { response: { status: r.status } });
      return r;
    }, { label: 'OIDCUserInfo' });
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch (err) {
    fail(scope, 'userinfo failed, using ID token claims', err);
    return null;
  }
}

/**
 * Role mapping from the configured admin group. Deliberately conservative about the two ways
 * this could lock an operator out — an absent groups claim is ignored (never read as "left the
 * group"), and the last remaining admin is never demoted.
 */
async function syncRole(
  userId: number,
  currentRole: string,
  groups: string[] | null,
  adminGroup: string | null,
  claimsPresent: boolean,
  scope: string,
): Promise<string> {
  if (!adminGroup || !claimsPresent || groups === null) return currentRole;
  const wantAdmin = groups.includes(adminGroup);
  const desired = wantAdmin ? 'admin' : 'user';
  if (desired === currentRole) return currentRole;
  if (!wantAdmin) {
    const admins = await prisma.user.count({ where: { role: 'admin' } });
    if (admins <= 1) {
      logEvent('warn', 'Auth', `${scope} group sync skipped demotion of user ${userId}: they are the last admin`);
      return currentRole;
    }
  }
  await prisma.user.update({ where: { id: userId }, data: { role: desired } });
  logEvent('info', 'Auth', `${scope} group sync: user ${userId} ${currentRole} → ${desired}`);
  return desired;
}

export function createOidcProvider(preset: OidcPreset): Provider {
  const PROVIDER_ID = preset.id;
  const SCOPE = `OIDC(${preset.id})`;
  const stateStore = new Map<string, PendingState>();

  function gc() {
    const now = Date.now();
    for (const [key, value] of stateStore) if (now - value.createdAt > STATE_TTL_MS) stateStore.delete(key);
  }

  async function getConfig(): Promise<ResolvedConfig | null> {
    const cfg = (await getProviderConfig(PROVIDER_ID)) as OidcConfig;
    const issuer = normalizeIssuer(cfg.issuer);
    const clientId = typeof cfg.clientId === 'string' ? cfg.clientId.trim() : '';
    const clientSecret = typeof cfg.clientSecret === 'string' ? cfg.clientSecret.trim() : '';
    if (!issuer || !clientId || !clientSecret) return null;
    const scopes = typeof cfg.scopes === 'string' && cfg.scopes.trim() ? cfg.scopes.trim() : preset.defaultScopes;
    const groupsClaim = typeof cfg.groupsClaim === 'string' && cfg.groupsClaim.trim()
      ? cfg.groupsClaim.trim()
      : DEFAULT_GROUPS_CLAIM;
    const adminGroup = typeof cfg.adminGroup === 'string' && cfg.adminGroup.trim() ? cfg.adminGroup.trim() : null;
    return {
      issuer,
      clientId,
      clientSecret,
      // `openid` is what makes the response an OIDC one; add it if the admin trimmed it away.
      scopes: scopes.split(/\s+/).includes('openid') ? scopes : `openid ${scopes}`,
      groupsClaim,
      adminGroup,
    };
  }

  const auth: AuthProvider = {
    config: {
      id: PROVIDER_ID,
      label: preset.label,
      type: 'oauth',
      configSchema: [
        {
          key: 'issuer',
          label: 'Issuer URL',
          type: 'url',
          required: true,
          placeholder: preset.issuerPlaceholder,
          help: `${preset.issuerHelp} Endpoints are read from <issuer>/.well-known/openid-configuration.`,
        },
        { key: 'clientId', label: 'Client ID', type: 'string', required: true },
        { key: 'clientSecret', label: 'Client secret', type: 'password', required: true },
        {
          key: 'displayName',
          label: 'Button label',
          type: 'string',
          placeholder: preset.label,
          help: 'Overrides the name on the login button ("Continue with …").',
        },
        {
          key: 'scopes',
          label: 'Scopes',
          type: 'string',
          default: preset.defaultScopes,
          help: 'Space-separated. `openid` is always included; add `groups` if your provider needs it to release group membership.',
        },
        {
          key: 'allowSignup',
          label: 'Allow new account creation',
          type: 'boolean',
          default: false,
          help: 'Create a LeMedia user the first time someone signs in. When off, only existing accounts (matched by linked identity or email) can sign in.',
        },
        {
          key: 'groupsClaim',
          label: 'Groups claim',
          type: 'string',
          default: DEFAULT_GROUPS_CLAIM,
          help: 'Claim that carries group membership, used only for the admin group below.',
        },
        {
          key: 'adminGroup',
          label: 'Admin group',
          type: 'string',
          placeholder: 'lemedia-admins',
          help: 'Members become admins on sign-in and are demoted when removed. Leave empty for no automatic role changes. The last remaining admin is never demoted.',
        },
        {
          key: 'autoRedirect',
          label: 'Send visitors straight to the provider',
          type: 'boolean',
          default: false,
          help: 'The login page redirects immediately. Open /login?local=1 to reach the password form or another provider.',
        },
      ],
    },

    async registerRoutes(app: FastifyInstance, helpers: AuthHelpers) {
      app.get<{ Querystring: { action?: string; ts?: string } }>(
        `/${PROVIDER_ID}/authorize`,
        { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
        async (request, reply) => {
          if (!(await isProviderEnabled(PROVIDER_ID))) return reply.redirect('/login?error=PROVIDER_DISABLED');
          const cfg = await getConfig();
          if (!cfg) return reply.status(503).send({ error: `${preset.label} is not configured` });

          const action = request.query.action === 'link' ? 'link' : 'login';
          // Sign-in passes the login page's Cloudflare check first; linking is already signed in.
          if (action === 'login' && !(await verifyTurnstileToken(request.query.ts, request.ip))) {
            return reply.redirect('/login?error=CAPTCHA_FAILED');
          }
          let userId: number | undefined;
          if (action === 'link') {
            try {
              await request.jwtVerify();
            } catch {
              return reply.redirect(`/login?next=${encodeURIComponent(request.url)}`);
            }
            userId = request.user.id;
          }

          const doc = await getDiscovery(cfg.issuer).catch((err) => {
            fail(SCOPE, 'discovery failed', err);
            return null;
          });
          if (!doc) return reply.redirect('/login?error=OIDC_DISCOVERY_FAILED');

          gc();
          const state = randomUUID();
          const nonce = randomUUID();
          const verifier = randomBytes(32).toString('base64url');
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          stateStore.set(state, { intent: action, userId, nonce, verifier, createdAt: Date.now() });

          const url = new URL(doc.authorization_endpoint);
          url.searchParams.set('client_id', cfg.clientId);
          url.searchParams.set('redirect_uri', resolveOAuthCallbackUrl(request, PROVIDER_ID));
          url.searchParams.set('response_type', 'code');
          url.searchParams.set('scope', cfg.scopes);
          url.searchParams.set('state', state);
          url.searchParams.set('nonce', nonce);
          url.searchParams.set('code_challenge', challenge);
          url.searchParams.set('code_challenge_method', 'S256');
          return reply.redirect(url.toString());
        },
      );

      app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(
        `/${PROVIDER_ID}/callback`,
        { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
        async (request, reply) => {
          if (!(await isProviderEnabled(PROVIDER_ID))) return reply.redirect('/login?error=PROVIDER_DISABLED');
          const { code, state, error } = request.query;
          if (error) {
            logEvent('warn', 'Auth', `${SCOPE} authorize returned ${error}: ${request.query.error_description ?? ''}`.trim());
            return reply.redirect(`/login?error=${error === 'access_denied' ? 'access_denied' : 'OIDC_ERROR'}`);
          }
          if (!code || !state) return reply.redirect('/login?error=OIDC_ERROR');
          const pending = stateStore.get(state);
          if (!pending) return reply.redirect('/login?error=OIDC_ERROR');
          stateStore.delete(state);

          const cfg = await getConfig();
          if (!cfg) return reply.status(503).send({ error: `${preset.label} is not configured` });

          try {
            const doc = await getDiscovery(cfg.issuer);
            const tokens = await exchangeCode(doc, cfg, code, resolveOAuthCallbackUrl(request, PROVIDER_ID), pending.verifier);
            if (!tokens.id_token) throw new Error('token response carried no id_token');

            let jwks = await getJwks(doc.jwks_uri);
            let idClaims: Record<string, unknown>;
            try {
              idClaims = verifyIdToken(tokens.id_token, {
                issuer: doc.issuer,
                clientId: cfg.clientId,
                nonce: pending.nonce,
                jwks,
              });
            } catch (err) {
              // A rotated signing key presents as "unknown key"; refresh the JWKS once before failing.
              if (!/signing key/i.test((err as Error).message)) throw err;
              jwks = await getJwks(doc.jwks_uri, true);
              idClaims = verifyIdToken(tokens.id_token, {
                issuer: doc.issuer,
                clientId: cfg.clientId,
                nonce: pending.nonce,
                jwks,
              });
            }

            const userInfo = await fetchUserInfo(doc, tokens.access_token, SCOPE);
            if (userInfo?.sub && userInfo.sub !== idClaims.sub) throw new Error('userinfo subject does not match the ID token');
            const claims: Record<string, unknown> = { ...idClaims, ...(userInfo ?? {}) };

            const subject = claimString(claims, 'sub');
            if (!subject) throw new Error('provider response has no subject');
            const email = claimString(claims, 'email');
            const displayName = claimString(claims, 'name', 'preferred_username', 'given_name') ?? email ?? subject;
            const avatar = avatarFromClaims(claims);
            const groups = groupsFromClaims(claims, cfg.groupsClaim);
            const claimsPresent = cfg.groupsClaim in claims;

            if (pending.intent === 'link' && pending.userId) {
              // An identity already linked to another account must not be silently moved: that
              // would let whoever controls it take over the other account's link.
              const taken = await prisma.userProvider.findUnique({
                where: { provider_providerId: { provider: PROVIDER_ID, providerId: subject } },
                select: { userId: true },
              });
              if (taken && taken.userId !== pending.userId) return reply.redirect('/login?error=OIDC_LINKED_ELSEWHERE');
              // One identity per user per provider: replace a previous link instead of adding a
              // second row (the userId+provider unique index otherwise rejects the insert).
              await prisma.$transaction([
                prisma.userProvider.deleteMany({
                  where: { userId: pending.userId, provider: PROVIDER_ID, NOT: { providerId: subject } },
                }),
                prisma.userProvider.upsert({
                  where: { userId_provider: { userId: pending.userId, provider: PROVIDER_ID } },
                  update: {
                    providerId: subject,
                    providerUsername: displayName,
                    providerEmail: email,
                    providerAvatar: avatar ?? null,
                  },
                  create: {
                    userId: pending.userId,
                    provider: PROVIDER_ID,
                    providerId: subject,
                    providerUsername: displayName,
                    providerEmail: email,
                    providerAvatar: avatar ?? null,
                  },
                }),
              ]);
              const user = await prisma.user.findUnique({ where: { id: pending.userId }, select: { role: true } });
              if (user) await syncRole(pending.userId, user.role, groups, cfg.adminGroup, claimsPresent, SCOPE);
              const { refreshUserAvatar } = await import('../../utils/avatarSource.js');
              await refreshUserAvatar(pending.userId);
              return reply.redirect('/?linked=oidc');
            }

            // New accounts need an email; linked accounts can sign in without one.
            let accountEmail = email;
            if (!accountEmail) {
              const linked = await prisma.userProvider.findUnique({
                where: { provider_providerId: { provider: PROVIDER_ID, providerId: subject } },
                include: { user: { select: { email: true } } },
              });
              if (!linked) return reply.redirect('/login?error=OIDC_NO_EMAIL');
              accountEmail = linked.user.email;
            }

            let resolved;
            try {
              resolved = await helpers.findOrCreateUser({
                provider: PROVIDER_ID,
                providerId: subject,
                providerUsername: displayName,
                providerEmail: email ?? accountEmail,
                email: accountEmail,
                displayName,
                avatar,
              });
            } catch (err) {
              if ((err as Error).message === 'SIGNUP_NOT_ALLOWED') return reply.redirect('/login?error=SIGNUP_NOT_ALLOWED');
              throw err;
            }

            const role = await syncRole(resolved.id, resolved.role, groups, cfg.adminGroup, claimsPresent, SCOPE);
            return setAuthCookie(reply, app, { ...resolved, role }).redirect('/');
          } catch (err) {
            fail(SCOPE, 'sign-in failed', err);
            return reply.redirect('/login?error=OIDC_ERROR');
          }
        },
      );
    },
  };

  return { auth };
}

export const pocketidProvider: Provider = createOidcProvider(POCKET_ID_PRESET);
export const authentikProvider: Provider = createOidcProvider(AUTHENTIK_PRESET);
