# TODOPWA

TODOPWA is a local-first task and planning app. It includes an Inbox, projects and lists, search and filters, Calendar, repetition, reminders while the app is open, Insights, JSON backup and restore, and CSV export. It runs on GitHub Pages with no account, subscription, backend, cloud sync, or analytics.

## Use and install

Open [TODOPWA](https://lennard978.github.io/todopwa/). The browser version works without installation. On desktop and Android, use the browser’s install or home-screen option when offered. In iPhone Safari, use Share, Add to Home Screen, and Open as Web App when offered. Open the app online and let its offline files finish caching before depending on offline access.

Task editing uses Web Locks so tabs cannot overwrite each other across storage transitions. Detailed work uses IndexedDB. The service worker and CacheStorage provide offline app files. Restore also checks that open app tabs can recognize workspace replacement. Optional browser features include StorageManager estimates and persistence requests and the Notifications API. Backup uses local file selection and download with SHA-256 validation. Unsupported coordination leaves task data read-only. Notification permissions remain local to the browser. Use the [owner device checklist](docs/device-acceptance.md) to record engine and physical-device verification separately.

## Tasks and data

- Open Today to preview the optional IndexedDB upgrade. Confirm the import, review verification, and activate separately. The original legacy checklist remains available as migration evidence.
- Use Tab and Shift+Tab to move through controls, Enter to submit quick-add, and Escape to dismiss Global Search or the mobile More menu. Calendar supports arrow-key movement between dates. Escape follows the editor’s draft-discard behavior. Browser shortcuts keep their usual meaning.
- See [calendar, repeating tasks, and reminders](docs/scheduling.md) for schedule limits and foreground reminder behavior. Alerts while the app is closed or suspended are unavailable.
- See [Insights](docs/insights.md) for metric definitions and historical limitations.
- Use [backup and restore](docs/backup.md) to download a local JSON file, move it manually, and restore it on another device. Backup files are plain text. A persistent-storage grant can reduce eviction risk. Clearing site data or deleting a browser profile can still remove tasks.

## Development and releases

Use the Node version range in package.json. Install with `npm ci`. Run `npm run dev` for editing and `npm run build` followed by `npm run preview` for production checks. Preview runs under `/todopwa/` so service-worker and install tests use production paths. Use synthetic data in isolated browser profiles.

Before promotion, run typecheck, lint, the complete test suite, the production build, dependency-tree verification, the production dependency audit, and Git whitespace checks. Verify the current remote tips, tag the last known-good source and Pages artifact, and fast-forward source and artifact branches in one non-force atomic push. Verify the Pages build and live asset hashes. The current worker waits until older app windows close before activating.

If an application update causes a regression, preserve the preceding source and artifact, keep users’ storage intact, and publish a reviewed forward fix. For a storage error, use the recovery view and review the available preserved data before changing storage mode. Use Settings to inspect a verified local backup. A restore is a replacement and requires separate confirmation. Never clear browser data as a routine release recovery step.
