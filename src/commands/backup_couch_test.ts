import { assertEquals } from "https://deno.land/std@0.184.0/testing/asserts.ts";
import { type CouchDoc, fetchAllDocs, uuidOf } from "./backup_couch.ts";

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
