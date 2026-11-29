import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.184.0/testing/asserts.ts";
import {
  type CouchDoc,
  fetchAllDocs,
  MAX_ATTEMPTS,
  RETRY_MAX_MS,
  uuidOf,
} from "./backup_couch.ts";

// Replace globalThis.fetch with `impl` for the duration of `fn`, restoring it
// afterward.
async function withFetch(
  impl: (url: string) => Response,
  fn: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) =>
    Promise.resolve(impl(String(input)))) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(rows: unknown[]): Response {
  return new Response(JSON.stringify({ total_rows: rows.length, rows }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

// A faithful _all_docs mock: serves a sorted store honoring limit/startkey/skip.
function couchServer(store: CouchDoc[]): (url: string) => Response {
  const sorted = [...store].sort((a, b) =>
    a._id < b._id ? -1 : a._id > b._id ? 1 : 0
  );
  return (url: string) => {
    const q = new URL(url).searchParams;
    const limit = Number(q.get("limit"));
    const skip = Number(q.get("skip") ?? "0");
    const startkeyRaw = q.get("startkey");
    let rows = sorted;
    if (startkeyRaw !== null) {
      const startkey = JSON.parse(startkeyRaw);
      rows = rows.filter((d) => d._id >= startkey);
    }
    rows = rows.slice(skip, skip + limit);
    return jsonResponse(
      rows.map((d) => ({ id: d._id, key: d._id, value: { rev: d._rev }, doc: d })),
    );
  };
}

Deno.test("fetchAllDocs: paginates, excludes _design, handles _rev/_conflicts", async () => {
  const store: CouchDoc[] = [
    { _id: "_design/x", _rev: "1-x", views: {} },
    { _id: "a", _rev: "1-a", db: "Tasks", title: "A" },
    { _id: "b", _rev: "1-b", db: "Tasks", title: "B" },
    { _id: "c", _rev: "2-c", _conflicts: ["1-old"], db: "Tasks", title: "C" },
    { _id: "d", _rev: "1-d", db: "Categories", title: "D" },
    { _id: "e", _rev: "1-e", db: "Goals", title: "E" },
  ];

  await withFetch(couchServer(store), async () => {
    // batchSize 2 forces several pages over the 5 real docs.
    const { docs, conflictedIds } = await fetchAllDocs("http://h/db", "Basic x", 2);

    assertEquals(docs.map((d) => d._id), ["a", "b", "c", "d", "e"]);
    // Design doc excluded.
    assertEquals(docs.some((d) => d._id.startsWith("_design")), false);
    // _rev stripped from normal records...
    assertEquals("_rev" in docs.find((d) => d._id === "a")!, false);
    assertEquals("_rev" in docs.find((d) => d._id === "d")!, false);
    // ...but kept on the conflicted one, with _conflicts removed.
    const c = docs.find((d) => d._id === "c")!;
    assertEquals(c._rev, "2-c");
    assertEquals("_conflicts" in c, false);
    assertEquals(conflictedIds, ["c"]);
  });
});

Deno.test("fetchAllDocs: dedupes ids repeated across pages", async () => {
  // Simulate a row reappearing across pages (e.g. a concurrent change). The
  // server ignores paging params and just replays overlapping pages.
  const pages = [
    [{ id: "a", doc: { _id: "a", _rev: "1-a" } }, { id: "b", doc: { _id: "b", _rev: "1-b" } }],
    [{ id: "b", doc: { _id: "b", _rev: "1-b" } }, { id: "c", doc: { _id: "c", _rev: "1-c" } }],
    [],
  ];
  let call = 0;
  await withFetch(() => jsonResponse(pages[call++] ?? []), async () => {
    const { docs } = await fetchAllDocs("http://h/db", "Basic x", 2);
    assertEquals(docs.map((d) => d._id), ["a", "b", "c"]);
  });
});

Deno.test("uuidOf: groups occurrence ids by trailing uuid", () => {
  assertEquals(uuidOf("2026-01-01_abc"), "abc");
  assertEquals(uuidOf("plainid"), "plainid");
  const groups = new Set(
    ["2026-01-01_abc", "2026-01-02_abc", "plain"].map(uuidOf),
  );
  assertEquals(groups.size, 2);
});

// Cloudant's rate-limit answer, optionally with Retry-After.
function rateLimited(retryAfter?: string): Response {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (retryAfter !== undefined) headers["Retry-After"] = retryAfter;
  return new Response(
    JSON.stringify({
      error: "too_many_requests",
      reason: "You`ve exceeded your rate limit allowance. Please try again later.",
    }),
    { status: 429, headers },
  );
}

// Answers 429 `times` times, then serves the store normally.
function limitedThen(times: number, store: CouchDoc[], retryAfter?: string) {
  const serve = couchServer(store);
  let calls = 0;
  return (url: string) => (++calls <= times ? rateLimited(retryAfter) : serve(url));
}

function recordingSleep(): { waits: number[]; sleep: (ms: number) => Promise<void> } {
  const waits: number[] = [];
  return { waits, sleep: (ms) => (waits.push(ms), Promise.resolve()) };
}

Deno.test("fetchAllDocs: retries a 429 with doubling backoff", async () => {
  const store: CouchDoc[] = [{ _id: "a", _rev: "1-a", db: "Tasks" }];
  const { waits, sleep } = recordingSleep();
  await withFetch(limitedThen(2, store), async () => {
    const { docs } = await fetchAllDocs("http://h/db", "Basic x", 1000, sleep);
    assertEquals(docs.map((d) => d._id), ["a"]);
  });
  assertEquals(waits, [2000, 4000]);
});

Deno.test("fetchAllDocs: waits as long as Retry-After says, up to the cap", async () => {
  const store: CouchDoc[] = [{ _id: "a", _rev: "1-a" }];
  for (const [header, expected] of [["7", 7000], ["600", RETRY_MAX_MS], ["soon", 2000]] as const) {
    const { waits, sleep } = recordingSleep();
    await withFetch(limitedThen(1, store, header), async () => {
      await fetchAllDocs("http://h/db", "Basic x", 1000, sleep);
    });
    assertEquals(waits, [expected], header);
  }
});

Deno.test("fetchAllDocs: gives up after MAX_ATTEMPTS and reports the 429", async () => {
  const { waits, sleep } = recordingSleep();
  await withFetch(() => rateLimited(), async () => {
    await assertRejects(
      () => fetchAllDocs("http://h/db", "Basic x", 1000, sleep),
      Error,
      "[429]",
    );
  });
  assertEquals(waits.length, MAX_ATTEMPTS - 1);
});

Deno.test("fetchAllDocs: other errors aren't retried", async () => {
  const { waits, sleep } = recordingSleep();
  await withFetch(() => new Response("nope", { status: 401 }), async () => {
    await assertRejects(() => fetchAllDocs("http://h/db", "Basic x", 1000, sleep), Error, "[401]");
  });
  assertEquals(waits, []);
});
