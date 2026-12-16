import { describe, expect, it } from 'vitest';
import { classifyTmdbToken } from './tmdbAuth.js';

const FALLBACK = 'fallback.jwt.token';

describe('classifyTmdbToken', () => {
  it('uses the fallback when no token is configured', () => {
    expect(classifyTmdbToken(undefined, FALLBACK)).toEqual({ token: FALLBACK, mode: 'v4_bearer' });
    expect(classifyTmdbToken('   ', FALLBACK)).toEqual({ token: FALLBACK, mode: 'v4_bearer' });
  });

  it('treats a 32-character hex value as a v3 API key', () => {
    const key = '2ae09c8b0f27e5cf69b19af52b134f9c';
    expect(classifyTmdbToken(key, FALLBACK)).toEqual({ token: key, mode: 'v3_api_key' });
    expect(classifyTmdbToken(`  ${key.toUpperCase()}  `, FALLBACK).mode).toBe('v3_api_key');
  });

  it('treats a JWT read access token as v4 bearer', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.signature';
    expect(classifyTmdbToken(jwt, FALLBACK)).toEqual({ token: jwt, mode: 'v4_bearer' });
  });

  it('rejects near-miss lengths as bearer rather than guessing an API key', () => {
    expect(classifyTmdbToken('a'.repeat(31), FALLBACK).mode).toBe('v4_bearer');
    expect(classifyTmdbToken('g'.repeat(32), FALLBACK).mode).toBe('v4_bearer');
  });
});
