# Backups and portability

In Settings, choose **Create backup** to request a JSON download. The file contains private data in plain text. Keep it somewhere secure and check the browser download before relying on the file. For a device transfer, copy that file yourself, open TODOPWA on the destination device, inspect it, make a separate backup of the destination if needed, and confirm replacement. Files remain on the device during inspection and restoration.

## Format 1

A UTF-8 JSON object contains the application ID, format version, source version, UTC export time, storage mode, selected theme, collection counts, and data. The lowercase SHA-256 checksum covers the envelope excluding the checksum field. Canonical encoding sorts object keys lexicographically and preserves array order using JSON string escaping and literals. This detects accidental changes and does not authenticate a sender. The reader accepts up to 32 MiB, 100,000 records, and 80 nested levels. It validates IDs, schemas, relationship and uniqueness invariants, scheduling and reminder links, and declared counts. Future format versions are rejected.

IndexedDB backups contain tasks, subtasks, projects, lists, categories, tags, task-tag links, recurrence rules, occurrences, reminder definitions, reminder delivery records, activity records, preferences, and deletion batches. Archived and soft-deleted records, timestamps, order, and IDs are included. Legacy backups contain the original checklist record shape in list order. CSV exports current tasks as UTF-8 with a BOM, quotes each field, doubles embedded quotes, and prefixes potentially executable spreadsheet formulas with an apostrophe. CSV omits relational history and cannot be restored.

## Authority and replacement

Inspection is read-only. Settings lists incoming and current counts before asking for explicit replacement confirmation. Backups and replacements acquire the same storage-authority lock as task editing and migration. A preview is bound to the observed workspace generation and data, and change after inspection requires a new inspection. The IndexedDB transaction replaces all portable tables, validates the result, verifies local activation evidence, and commits once. Exceptions abort the entire transaction. Entity revisions are raised above all present revisions and the persistent restore high-water mark. Each replacement also changes the workspace generation. Open editors become unavailable, and reactive lists refresh after the commit.

Migration records, source fingerprints, raw preservation snapshots, local authority settings, and application metadata are excluded. The destination retains its own migration evidence and original localStorage bytes. When a locally migrated ID is absent from the incoming data, a retired local tombstone satisfies the unchanged verifier without retaining portable task contents. These evidence rows are excluded from subsequent backups. Restore requires a running compatible service worker and all open app clients to acknowledge the current restore protocol. This allows current tabs to refresh and blocks older tabs that cannot handle replacement. Close older tabs and reopen the application when prompted. No worker is forced to activate.

Legacy replacement uses the same lock and updates the existing `items` value in one atomic localStorage write after invalidating stale editors. If a quota error prevents the write, the prior checklist stays intact and affected editors must reopen. An IndexedDB file requires an explicit upgrade on a legacy destination. Restore does not downgrade an IndexedDB workspace. A backup’s theme can be applied separately after successful replacement.

## Reminders and local durability

Future pending reminders remain pending. Past pending reminders are retained as cancelled to avoid replay. Acknowledgements, skips, recurrence history and delivery records remain available. Notification permissions and enablement are device-specific. Restore resets IndexedDB notification enablement, preserves history, and reconciles occurrences using the existing bounded scheduler.

Settings displays browser-reported persistence and quota estimates where available. The user can request persistence explicitly. Clearing site data or removing a browser profile can still remove tasks. Cache contents, browser permissions, lock ownership, and transient runtime state are excluded from backups.
