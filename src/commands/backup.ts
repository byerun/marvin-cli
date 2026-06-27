import { getOptions, globalOptionHelp } from "../options.ts";
import { Params, Options } from "../types.ts";
import { type CouchDoc, fetchAllDocs, uuidOf } from "./backup_couch.ts";

// Back up the entire Marvin account by dumping the CouchDB/Cloudant sync
// database directly. The public API has no bulk-export endpoint, but every
// document lives in a single sync database that we can read with the
// syncServer/syncDatabase/syncUser/syncPassword credentials from the API
// strategy settings. The CouchDB plumbing lives in backup_couch.ts.
export default async function backup(params: Params, cmdOpt: Options) {
  if (cmdOpt.help) {
    console.log(backupHelp);
    Deno.exit(0);
  }

  if (params.length !== 0) {
    console.error(backupHelp);
    Deno.exit(1);
  }

  const opt = getOptions();

  const missing = ["syncServer", "syncDatabase", "syncUser", "syncPassword"]
    .filter((key) => !opt[key as keyof typeof opt]);
  if (missing.length > 0) {
    console.error(
      `Missing sync credentials: ${missing.join(", ")}.\n` +
      `The backup command reads your Marvin data directly from its CouchDB\n` +
      `sync database. Grab syncServer, syncDatabase, syncUser, and\n` +
      `syncPassword from the API strategy settings (or\n` +
      `https://app.amazingmarvin.com/?api) and save them with e.g.\n` +
      `    marvin config syncServer https://...\n` +
      `    marvin config syncDatabase ...\n` +
      `    marvin config syncUser ...\n` +
      `    marvin config syncPassword ...`,
    );
    Deno.exit(1);
  }

  const server = (opt.syncServer as string).replace(/\/+$/, "");
  const database = encodeURIComponent(opt.syncDatabase as string);
  const baseUrl = `${server}/${database}`;
  const authHeader = "Basic " + btoa(`${opt.syncUser}:${opt.syncPassword}`);

  let result: { docs: CouchDoc[]; conflictedIds: string[] };
  try {
    result = await fetchAllDocs(baseUrl, authHeader);
  } catch (err) {
    console.error(`Backup failed: ${errMessage(err)}`);
    Deno.exit(1);
  }

  const { docs, conflictedIds } = result;
  const json = JSON.stringify(docs, null, 2);

  // Where to write: -o/--output, defaulting to a dated file in the current
  // directory. Use "-o -" to write to stdout instead.
  const output = typeof cmdOpt.output === "string" ? cmdOpt.output : null;
  const toStdout = output === "-";
  const dest = toStdout ? null : (output ?? defaultFilename());

  if (toStdout) {
    console.log(json);
  } else {
    try {
      Deno.writeTextFileSync(dest as string, json);
    } catch (err) {
      console.error(`Failed to write backup to "${dest}": ${errMessage(err)}`);
      Deno.exit(1);
    }
  }

  // Diagnostics go to stderr so they don't corrupt piped JSON, and respect
  // --quiet. The conflict warning (below) is printed regardless.
  if (!opt.quiet) {
    console.error(
      `Backed up ${docs.length} records to ${toStdout ? "stdout" : dest}`,
    );
  }
  reportConflicts(conflictedIds);
  Deno.exit(0);
}

// Warn about records in a sync-conflict state, counting them the way Marvin's
// Database Check does (see uuidOf). Printed even with --quiet, since it signals
// a data-integrity problem.
function reportConflicts(conflictedIds: string[]): void {
  if (conflictedIds.length === 0) {
    return;
  }
  const groups = new Set(conflictedIds.map(uuidOf)).size;
  console.error(
    `⚠ ${groups} unresolved sync conflict(s) detected ` +
    `(${conflictedIds.length} conflicted record(s)) — ` +
    `resolve via Marvin's Database Check`,
  );
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function defaultFilename(): string {
  // Match the name the Marvin GUI uses, e.g. MarvinBackup-20260626.json
  // (local date, YYYYMMDD).
  const d = new Date();
  const stamp = `${d.getFullYear()}` +
    `${String(d.getMonth() + 1).padStart(2, "0")}` +
    `${String(d.getDate()).padStart(2, "0")}`;
  return `MarvinBackup-${stamp}.json`;
}

export const backupHelp = `
marvin backup [-o <file>]

Back up your entire Marvin account.

This reads every record directly from your Marvin CouchDB/Cloudant sync
database (the public API has no bulk-export endpoint) and writes them to a
JSON file as an array of records. The format mirrors Marvin's own backup
files (the internal "_rev" field is omitted), so it can be inspected or
re-imported.

If any records are in an unresolved sync-conflict state, a warning is printed
and those records keep their "_rev" field as a marker (just like Marvin's own
backups) — resolve them via Marvin's Database Check.

Note: this is a live read of the database, not a guaranteed point-in-time
snapshot; for the most consistent result, back up when Marvin isn't actively
syncing.

This is equivalent to Marvin's GUI backup with "Device Local Settings/Data"
left unchecked: it includes everything in the sync database, but not data that
isn't synced between your devices (trashed items, which sections are
opened/closed, etc.), which the sync database doesn't hold.

You must first configure your sync credentials (one-time):
    marvin config syncServer https://...
    marvin config syncDatabase ...
    marvin config syncUser ...
    marvin config syncPassword ...
Find these in the API strategy settings or at
https://app.amazingmarvin.com/?api.

EXAMPLE:
    # Write a timestamped backup file to the current directory
    $ marvin backup

    # Write to a specific file
    $ marvin backup -o my-backup.json

    # Write to stdout (e.g. to pipe elsewhere)
    $ marvin backup -o -

OPTIONS:
    -o, --output <file>
        Where to write the backup. Defaults to MarvinBackup-<YYYYMMDD>.json
        in the current directory (matching the Marvin GUI's naming). Use "-"
        to write to stdout.

    --sync-server <url>
    --sync-database <name>
    --sync-user <user>
    --sync-password <password>
        Provide sync credentials for this run instead of reading them from
        config. Useful for keeping syncPassword out of the plaintext config
        file, e.g. --sync-password "$MARVIN_SYNC_PASSWORD".

${globalOptionHelp}
`.trim();
