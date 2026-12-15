/**
 * Turn a failed read of Radarr's list service (api.radarr.video, the proxy that serves IMDb lists
 * to both Radarr and LeMedia) into a message an admin can act on.
 *
 * A 404 from a chart endpoint is an upstream failure — those endpoints are not per-list, so
 * "is it public?" was misleading when Radarr's chart routes broke. Per-list URLs (ls…, ur…) can
 * legitimately 404 when private, so both possibilities are named there. Auth and 5xx responses
 * are always the service failing.
 */
export function imdbServiceErrorMessage(term: string | undefined, status: number | null): string {
  const chart = term === 'top250' || term === 'popular';
  if (status === 404) {
    return chart
      ? "IMDb chart unavailable: Radarr's list service (api.radarr.video) returned 404. Its chart endpoints are failing upstream; retry later or use an MDBList mirror."
      : "IMDb list not found (it may be private), or Radarr's list service is failing. Retry later or use an MDBList mirror.";
  }
  if (status != null) {
    return `IMDb lists are read through Radarr's list service, which answered HTTP ${status}. This is an upstream failure; retry later or use an MDBList mirror.`;
  }
  return "IMDb list could not be read through Radarr's list service; retry later or use an MDBList mirror.";
}
