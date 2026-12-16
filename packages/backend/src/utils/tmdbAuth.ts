/**
 * TMDB issues two credential styles:
 *  - v4 Read Access Token: a JWT sent as `Authorization: Bearer <token>`
 *  - v3 API key: 32 hex characters sent as the `api_key` query parameter
 * `TMDB_API_TOKEN` accepts either; this classifies the value so the client uses the right
 * channel instead of sending a v3 key as a Bearer token (which TMDB rejects with 401).
 */
export type TmdbCredentialMode = 'v3_api_key' | 'v4_bearer';

export interface TmdbCredential {
  token: string;
  mode: TmdbCredentialMode;
}

export function classifyTmdbToken(raw: string | undefined, fallback: string): TmdbCredential {
  const token = (raw ?? '').trim() || fallback;
  return {
    token,
    mode: /^[0-9a-f]{32}$/i.test(token) ? 'v3_api_key' : 'v4_bearer',
  };
}
