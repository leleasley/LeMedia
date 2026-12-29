export interface DigitalReleaseView {
  date: string;
  kind?: string | null;
  region?: string | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Resolve the digital release shown on a movie detail page.
 *
 * The stored DB fields win. On the very first view of an untracked movie there is no DB row yet,
 * so the detail endpoint supplies an inline `digitalRelease` payload — that payload is an object
 * `{ date, kind, region }`, NOT a bare date string. Treating it as a string (`[object Object]T00:00:00`)
 * produced "Invalid Date" until the background hydration wrote the date to the DB and the page was
 * reopened.
 */
export function resolveDigitalRelease(
  media: { digitalRelease?: unknown } | null | undefined,
  dbMedia?: { digitalReleaseDate?: string | null; digitalReleaseKind?: string | null; digitalReleaseRegion?: string | null } | null,
): DigitalReleaseView | null {
  const dbDate = dbMedia?.digitalReleaseDate;
  if (typeof dbDate === 'string' && ISO_DATE.test(dbDate)) {
    return { date: dbDate, kind: dbMedia?.digitalReleaseKind ?? null, region: dbMedia?.digitalReleaseRegion ?? null };
  }
  const inline = media?.digitalRelease;
  if (typeof inline === 'string' && ISO_DATE.test(inline)) return { date: inline, kind: null, region: null };
  if (inline && typeof inline === 'object') {
    const record = inline as Record<string, unknown>;
    const date = typeof record.date === 'string' ? record.date : null;
    if (date && ISO_DATE.test(date)) {
      return {
        date,
        kind: typeof record.kind === 'string' ? record.kind : null,
        region: typeof record.region === 'string' ? record.region : null,
      };
    }
  }
  return null;
}
