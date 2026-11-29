// CouchDB/Cloudant access for the `backup` command. Kept free of any config,
// filesystem, or process I/O so it can be unit-tested with a mocked `fetch`
// (see backup_couch_test.ts).

// deno-lint-ignore no-explicit-any
export type CouchDoc = Record<string, any>;

// How many documents to fetch per request when paginating _all_docs. Keeping
// this bounded avoids huge responses / timeouts on large accounts.
export const BATCH_SIZE = 1000;

// Abort a single page request that hangs, so a dead connection fails fast
// instead of waiting forever.
export const REQUEST_TIMEOUT_MS = 30_000;

// Cloudant, which hosts Marvin's sync database, limits requests per second
// across the whole account and answers 429 when that's used up, even for a
// single request. The limit is shared, so a busy second can refuse a backup
// that makes only a few requests. A short wait almost always clears it: try a
// page up to MAX_ATTEMPTS times, waiting as long as Retry-After says or else
// doubling from RETRY_BASE_MS, never longer than RETRY_MAX_MS.
export const MAX_ATTEMPTS = 5;
export const RETRY_BASE_MS = 2_000;
export const RETRY_MAX_MS = 30_000;

export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function retryDelayMs(res: Response, attempt: number): number {
  // Retry-After can also be an HTTP date; anything but a positive number of
  // seconds falls back to the backoff.
  const seconds = Number(res.headers.get("Retry-After"));
  const ms = Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : RETRY_BASE_MS * 2 ** (attempt - 1);
  return Math.min(ms, RETRY_MAX_MS);
}

// One page request, retried while Cloudant says 429.
async function fetchPage(url: string, authHeader: string, sleep: Sleep): Promise<Response> {
  for (let attempt = 1;; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "GET",
        headers: { "Authorization": authHeader },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "TimeoutError") {
        throw new Error(`request timed out after ${REQUEST_TIMEOUT_MS / 1000}s`);
      }
      throw err;
    }
    if (res.status !== 429 || attempt >= MAX_ATTEMPTS) {
      return res;
    }
    await res.body?.cancel();
    const delay = retryDelayMs(res, attempt);
    console.error(
      `Rate limited by the sync database (429); retrying in ${delay / 1000}s ` +
        `(attempt ${attempt + 1} of ${MAX_ATTEMPTS})`,
    );
    await sleep(delay);
  }
}

// Page through _all_docs?include_docs=true&conflicts=true, returning every
// document (design documents excluded, since they are CouchDB internals rather
// than Marvin data and aren't part of Marvin's own backup format).
//
// To mirror Marvin's GUI backup format we drop the CouchDB-internal `_rev`
// field, which is present on every document over the API but which the GUI
// omits — except on documents whose revision tree is in a conflicted state,
// where the GUI keeps `_rev` as a marker. `conflicts=true` makes CouchDB add a
// `_conflicts` array to exactly those documents, so we use it to decide which
// records keep `_rev` (and we strip the `_conflicts` array itself, which the
// GUI doesn't emit). The `_id`s of conflicted records are returned so the
// caller can warn about them.
//
// `batchSize` and `sleep` are injectable so tests can exercise pagination
// without thousands of fixtures, and retries without waiting.
export async function fetchAllDocs(
  baseUrl: string,
  authHeader: string,
  batchSize: number = BATCH_SIZE,
  sleep: Sleep = realSleep,
): Promise<{ docs: CouchDoc[]; conflictedIds: string[] }> {
  const docs: CouchDoc[] = [];
  const conflictedIds: string[] = [];
  const seen = new Set<string>();
  let startkey: string | null = null;

  for (;;) {
    let url =
      `${baseUrl}/_all_docs?include_docs=true&conflicts=true&limit=${batchSize}`;
    if (startkey !== null) {
      // startkey is inclusive, so skip=1 avoids re-fetching the boundary doc.
      url += `&startkey=${encodeURIComponent(JSON.stringify(startkey))}&skip=1`;
    }

    const res = await fetchPage(url, authHeader, sleep);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`[${res.status}] ${text || res.statusText}`);
    }

    const body = await res.json();
    const rows: { id: string; doc?: CouchDoc }[] = body.rows ?? [];
    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      // Skip design docs (CouchDB internals) and any id already collected. The
      // dedupe guards against a row reappearing across pages if the database
      // changes mid-dump — this is a live read, not a point-in-time snapshot.
      if (!row.doc || row.id.startsWith("_design/") || seen.has(row.id)) {
        continue;
      }
      seen.add(row.id);
      const doc = row.doc;
      if (Array.isArray(doc._conflicts) && doc._conflicts.length > 0) {
        // Conflicted: keep `_rev` as Marvin's conflict marker, drop the
        // `_conflicts` array (which the GUI backup doesn't include).
        delete doc._conflicts;
        conflictedIds.push(doc._id);
      } else {
        // Normal record: the GUI backup omits `_rev`.
        delete doc._rev;
      }
      docs.push(doc);
    }

    // Loop control uses the raw rows (not the deduped docs): a short page means
    // we've reached the end, and the next startkey is the last raw id.
    if (rows.length < batchSize) {
      break;
    }
    startkey = rows[rows.length - 1].id;
  }

  return { docs, conflictedIds };
}

// Group key for a conflicted record's _id. Recurring-task occurrences share one
// UUID (the _id is "YYYY-MM-DD_<uuid>"), so a single conflicted recurring task
// appears as several conflicted occurrence records; grouping by the trailing
// UUID yields a count that matches Marvin's Database Check. This mirrors
// marvin-backup-tools' check_integrity.py so the two agree. It's an approximate
// grouping (a non-occurrence id that happened to contain "_" would group oddly),
// but it only affects the warning count, never the backed-up data.
export function uuidOf(id: string): string {
  const i = id.indexOf("_");
  return i === -1 ? id : id.slice(i + 1);
}
