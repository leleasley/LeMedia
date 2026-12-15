import { describe, expect, it } from 'vitest';
import { imdbServiceErrorMessage } from './imdbError.js';

describe('imdbServiceErrorMessage', () => {
  it('explains a chart 404 as an upstream chart failure, not a private list', () => {
    for (const term of ['top250', 'popular']) {
      const msg = imdbServiceErrorMessage(term, 404);
      expect(msg).toMatch(/chart unavailable/i);
      expect(msg).toMatch(/upstream/i);
      expect(msg).not.toMatch(/is it public/i);
    }
  });

  it('keeps private-list wording for per-list URLs that 404, while naming the service', () => {
    const msg = imdbServiceErrorMessage('ls006399985', 404);
    expect(msg).toMatch(/may be private/i);
    expect(msg).toMatch(/Radarr's list service/i);
  });

  it('names the HTTP status for auth and server failures', () => {
    for (const status of [401, 403, 500, 503]) {
      const msg = imdbServiceErrorMessage('top250', status);
      expect(msg).toContain(`HTTP ${status}`);
      expect(msg).toMatch(/upstream/i);
    }
  });

  it('suggests an MDBList mirror in every variant', () => {
    for (const [term, status] of [['top250', 404], ['ls1', 404], ['top250', 500], [undefined, null]] as const) {
      expect(imdbServiceErrorMessage(term, status)).toMatch(/MDBList mirror/i);
    }
  });
});
