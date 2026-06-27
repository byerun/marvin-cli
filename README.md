marvin-cli

A command-line tool for interfacing with the Amazing Marvin desktop app and public API.

# Word of Warning

This is a work-in-progress. Not all documented features are working and/or
working as expected. PRs welcome!

# Background

While you can use Marvin's public API to create tasks, scripting is a bit
easier with a command-line tool so that you can:

```bash
marvin add task "Example +today"
```

But even more importantly, until now scripting wasn't possible for desktop
users who disable cloud sync. As of 1.60.0 you can run a
[local API server](https://help.amazingmarvin.com/en/articles/5165191-desktop-local-api-server)
which serves a subset of the public API, plus some bonus commands that only
work on desktop.

So marvin-cli can either communicate with the public API or a desktop app
instance.

# Commands

```
COMMANDS:
    api      - View API docs
    config   - Get/set config values for marvin-cli
    add      - Add a Task, Project, or other
    due      - Get open Tasks & Projects due today (or earlier)
    get      - Read an arbitrary document from your database
    today    - List Tasks and Projects that are scheduled today
    tracking - Get the currently tracked task
    backup   - Back up your entire account to a JSON file
    update   - Update a Task, Project, or other (not yet implemented)
    delete   - Delete a Task, Project, or other (not yet implemented)
    help     - Help about any command

DESKTOP COMMANDS:
    run      - Start the desktop app (not yet implemented)
    quickAdd - Open desktop quick add
    list     - List Tasks/Projects, optionally filtered
    restore  - Restore backups (not yet implemented)
    quit     - Shut down the app (not yet implemented)
```

# Backup

`marvin backup` dumps your entire account to a JSON file (an array of
records, mirroring Marvin's own backup format). Marvin's public API has no
bulk-export endpoint, so this reads directly from your CouchDB/Cloudant sync
database. Find the sync credentials in the API strategy settings or at
https://app.amazingmarvin.com/?api.

You can pass the credentials per run with `--sync-server`, `--sync-database`,
`--sync-user`, and `--sync-password`. Passing `--sync-password` this way keeps
it out of the plaintext config file:

```bash
marvin backup \
  --sync-server https://... \
  --sync-database XYZ \
  --sync-user XYZ \
  --sync-password "$MARVIN_SYNC_PASSWORD"
```

Alternatively, save them once with `marvin config` so you can just run
`marvin backup` (note this writes them, including `syncPassword`, to the
plaintext config file):

```bash
marvin config syncServer https://...
marvin config syncDatabase XYZ
marvin config syncUser XYZ
marvin config syncPassword XYZ
```

Either way, control the output with `-o`:

```bash
marvin backup                   # writes MarvinBackup-<YYYYMMDD>.json
marvin backup -o my-backup.json
marvin backup -o -              # write to stdout
```

The backup also surfaces sync conflicts: if any records are in an unresolved
conflict state, a warning is printed and those records keep their internal
`_rev` field as a marker (matching Marvin's own backups). Resolve them via
Marvin's Database Check.

This is a live read of the database, not a guaranteed point-in-time snapshot —
for the most consistent result, back up when Marvin isn't actively syncing.

This is equivalent to Marvin's
[GUI backup](https://help.amazingmarvin.com/en/articles/2278325-how-to-backup-your-data)
with the **Device Local Settings/Data** option left unchecked: it includes
everything in the sync database, but not data that isn't synced between your
devices (trashed items, which sections are opened/closed, etc.), which the sync
database doesn't hold.

# Installation

Download a release for your platform [here](https://github.com/amazingmarvin/marvin-cli/releases).

# Building

* Install deno
* Clone repository
* Run `./build` (or `BUILD.bat` on windows)
* Copy `marvin-cli` (or `marvin-cli.exe` on windows) to your path

# Configuring

Get your API Token from https://app.amazingmarvin.com/?api (or find it in the API strategy settings) then run `marvin config apiToken XYZ` or use the `--api-token` command line option.
