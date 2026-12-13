import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  discoveryUrls,
  groupsFromClaims,
  normalizeIssuer,
  pickTokenAuthMethod,
  verifyIdToken,
  type OidcJwks,
} from './core.js';

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function rsaKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  return { privateKey, jwk: { ...jwk, kid } };
}

function ecKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  return { privateKey, jwk: { ...jwk, kid } };
}

function token(privateKey: KeyObject, alg: string, kid: string, claims: Record<string, unknown>, ec = false) {
  const head = b64({ alg, kid, typ: 'JWT' });
  const body = b64(claims);
  const data = Buffer.from(`${head}.${body}`);
  const signature = sign('sha256', data, ec ? { key: privateKey, dsaEncoding: 'ieee-p1363' } : privateKey);
  return `${head}.${body}.${signature.toString('base64url')}`;
}

const ISSUER = 'https://id.example.com/application/o/lemedia/';
const CLIENT = 'lemedia';
const NOW = 1_800_000_000;

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: ISSUER,
    aud: CLIENT,
    sub: 'user-1',
    email: 'viewer@example.com',
    exp: NOW + 300,
    iat: NOW - 5,
    nonce: 'nonce-1',
    ...overrides,
  };
}

describe('normalizeIssuer', () => {
  it('trims and removes trailing slashes', () => {
    expect(normalizeIssuer('  https://id.example.com/application/o/lemedia/  ')).toBe(
      'https://id.example.com/application/o/lemedia',
    );
  });

  it('keeps a plain origin', () => {
    expect(normalizeIssuer('https://id.example.com')).toBe('https://id.example.com');
  });

  it('allows http for local testing', () => {
    expect(normalizeIssuer('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
  });

  it('rejects non-URL, empty and non-http values', () => {
    expect(normalizeIssuer('')).toBeNull();
    expect(normalizeIssuer('   ')).toBeNull();
    expect(normalizeIssuer('id.example.com')).toBeNull();
    expect(normalizeIssuer('ftp://id.example.com')).toBeNull();
    expect(normalizeIssuer(42)).toBeNull();
  });
});

describe('discoveryUrls', () => {
  it('appends the well-known segment to the issuer path', () => {
    expect(discoveryUrls('https://id.example.com/application/o/lemedia/')[0]).toBe(
      'https://id.example.com/application/o/lemedia/.well-known/openid-configuration',
    );
  });

  it('offers the RFC 8414 form as a fallback', () => {
    expect(discoveryUrls('https://id.example.com/realms/home')).toEqual([
      'https://id.example.com/realms/home/.well-known/openid-configuration',
      'https://id.example.com/.well-known/openid-configuration/realms/home',
    ]);
  });

  it('does not repeat itself for a root issuer', () => {
    expect(discoveryUrls('https://id.example.com')).toEqual([
      'https://id.example.com/.well-known/openid-configuration',
    ]);
  });

  it('returns nothing for an invalid issuer', () => {
    expect(discoveryUrls('not a url')).toEqual([]);
  });
});

describe('pickTokenAuthMethod', () => {
  it('prefers client_secret_basic', () => {
    expect(pickTokenAuthMethod(['client_secret_post', 'client_secret_basic'])).toBe('basic');
  });

  it('falls back to client_secret_post', () => {
    expect(pickTokenAuthMethod(['client_secret_post'])).toBe('post');
  });

  it('defaults to basic when the provider advertises nothing', () => {
    expect(pickTokenAuthMethod(undefined)).toBe('basic');
    expect(pickTokenAuthMethod([])).toBe('basic');
  });
});

describe('groupsFromClaims', () => {
  it('reads an array of strings', () => {
    expect(groupsFromClaims({ groups: ['lemedia-admins', 'family'] }, 'groups')).toEqual([
      'lemedia-admins',
      'family',
    ]);
  });

  it('splits a single string', () => {
    expect(groupsFromClaims({ groups: 'lemedia-admins, family' }, 'groups')).toEqual([
      'lemedia-admins',
      'family',
    ]);
  });

  it('reads objects with name or value', () => {
    expect(groupsFromClaims({ groups: [{ name: 'admins' }, { value: 'family' }] }, 'groups')).toEqual([
      'admins',
      'family',
    ]);
  });

  it('distinguishes an absent claim from an empty one', () => {
    expect(groupsFromClaims({}, 'groups')).toBeNull();
    expect(groupsFromClaims({ groups: [] }, 'groups')).toEqual([]);
    expect(groupsFromClaims({ groups: '' }, 'groups')).toEqual([]);
  });
});

describe('verifyIdToken', () => {
  const rsa = rsaKey('key-1');
  const jwks: OidcJwks = { keys: [rsa.jwk as never] };

  it('accepts a correctly signed RS256 token and returns its claims', () => {
    const result = verifyIdToken(token(rsa.privateKey, 'RS256', 'key-1', claims()), {
      issuer: ISSUER,
      clientId: CLIENT,
      nonce: 'nonce-1',
      jwks,
      now: NOW,
    });
    expect(result.sub).toBe('user-1');
    expect(result.email).toBe('viewer@example.com');
  });

  it('accepts an ES256 token with the raw JWS signature encoding', () => {
    const ec = ecKey('ec-1');
    const result = verifyIdToken(token(ec.privateKey, 'ES256', 'ec-1', claims(), true), {
      issuer: ISSUER,
      clientId: CLIENT,
      nonce: 'nonce-1',
      jwks: { keys: [ec.jwk as never] },
      now: NOW,
    });
    expect(result.sub).toBe('user-1');
  });

  it('rejects a tampered payload', () => {
    const [head, , sig] = token(rsa.privateKey, 'RS256', 'key-1', claims()).split('.');
    const forged = b64(claims({ sub: 'someone-else' }));
    expect(() =>
      verifyIdToken(`${head}.${forged}.${sig}`, { issuer: ISSUER, clientId: CLIENT, jwks, now: NOW }),
    ).toThrow(/signature/);
  });

  it('rejects a nonce that does not match the request', () => {
    expect(() =>
      verifyIdToken(token(rsa.privateKey, 'RS256', 'key-1', claims({ nonce: 'other' })), {
        issuer: ISSUER,
        clientId: CLIENT,
        nonce: 'nonce-1',
        jwks,
        now: NOW,
      }),
    ).toThrow(/nonce/);
  });

  it('rejects a token for another client', () => {
    expect(() =>
      verifyIdToken(token(rsa.privateKey, 'RS256', 'key-1', claims({ aud: 'another-app' })), {
        issuer: ISSUER,
        clientId: CLIENT,
        jwks,
        now: NOW,
      }),
    ).toThrow(/audience/);
  });

  it('rejects a token from another issuer', () => {
    expect(() =>
      verifyIdToken(token(rsa.privateKey, 'RS256', 'key-1', claims({ iss: 'https://evil.example' })), {
        issuer: ISSUER,
        clientId: CLIENT,
        jwks,
        now: NOW,
      }),
    ).toThrow(/issuer/);
  });

  it('rejects an expired token', () => {
    expect(() =>
      verifyIdToken(token(rsa.privateKey, 'RS256', 'key-1', claims({ exp: NOW - 3600 })), {
        issuer: ISSUER,
        clientId: CLIENT,
        jwks,
        now: NOW,
      }),
    ).toThrow(/expired/);
  });

  it('rejects HMAC and unsigned tokens', () => {
    for (const alg of ['HS256', 'none']) {
      expect(() =>
        verifyIdToken(token(rsa.privateKey, alg, 'key-1', claims()), {
          issuer: ISSUER,
          clientId: CLIENT,
          jwks,
          now: NOW,
        }),
      ).toThrow(/algorithm/);
    }
  });

  it('reports an unknown kid distinctly, so the provider can refresh its JWKS after a rotation', () => {
    const published = rsaKey('key-2');
    const unpublished = rsaKey('key-3');
    expect(() =>
      verifyIdToken(token(unpublished.privateKey, 'RS256', 'key-3', claims()), {
        issuer: ISSUER,
        clientId: CLIENT,
        jwks: { keys: [rsa.jwk as never, published.jwk as never] },
        now: NOW,
      }),
    ).toThrow(/signing key/);
  });
});
