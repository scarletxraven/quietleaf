# Quietleaf — offline-first reading PWA

A responsive personal PDF/EPUB library. Imported files, preferences, notes, and reading state are stored in the current browser's IndexedDB. No application backend or account is used.

## Requirements
- Node.js 20.19+ or 22.12+
- npm

## Run locally
```bash
npm install
npm run dev
```
Open the local URL printed by Vite. Use the file picker to import PDF and EPUB books.

## Production build
```bash
npm run build
npm run preview
```
Deploy the contents of `dist/` to any static host that serves HTTPS. A service worker is generated for the app shell. The first visit needs a connection to download the app; after it has been installed/cached, the shell can open offline.

## Local storage and offline behavior

Quietleaf has no application backend or account. Each browser profile has its own library:

- **IndexedDB** stores imported book files as `Blob`s, along with book metadata, reading state, notes, and preferences. Importing makes a local copy, so the original file can be removed from Downloads.
- **Cache Storage** is used by the production service worker to cache application resources. It does not store imported books.
- The first visit needs a connection to load the app. After the production app shell has been cached, books already imported into IndexedDB can be opened offline.

On startup, Quietleaf requests persistent storage when the browser supports it and shows the result and browser-reported usage estimate in Settings. The request may not be granted, and quota estimates are not guarantees; the app currently warns when an import fails for lack of storage, but does not proactively predict when storage is getting full. Browser eviction, clearing site data, uninstalling the PWA, or switching browser profiles can still remove or isolate the library. Keep independent copies of important books until backup/export is available. Serve the production app over HTTPS; localhost is suitable for development.

## Current storage schema

The current IndexedDB database is `quietleaf-local` (version 2):

| Store | Current contents |
| --- | --- |
| `books` | Book metadata and cover |
| `bookFiles` | Imported PDF/EPUB `Blob` data |
| `readingProgress` | Progress, PDF page and within-page position, EPUB CFI, completion, accumulated reading time, and forward pages-read count |
| `readingSessions` | Start/end timestamps and reading duration |
| `bookmarks`, `highlights`, `notes` | Saved locations and annotations, stored by kind |
| `collections` | User-created collections and their book memberships |
| `settings` | Themes, reading layout, and daily goal |

The version 1-to-2 upgrade moves existing files, progress, bookmarks, highlights, and sessions into the new stores. PDF page and within-page positions and EPUB CFIs are saved while reading and restored when reopening a book. Notes may be scoped to a book or page; highlights store a color and either PDF text-layer offsets or an EPUB CFI for reapplying them. In scroll mode, reader controls hide while scrolling and return when the reading area is tapped. Progress and reading-time checkpoints are written periodically and when the reader is hidden or closed.

## Backup and future work

The store layout is in place, but user-facing backup, restore, and cross-device transfer are not implemented. Future backups should use a versioned export format containing book files and their related metadata, progress, notes, sessions, collections, and settings.

## Current v1 implementation
- PDF/EPUB library with title/author search, grid/list views, and recently opened, title, or date-added sorting.
- Smart library filters, custom collections, favorites, completion and archive/restore actions, and book details.
- Deleting a book also removes its file, progress, sessions, annotations, and collection memberships.
- IndexedDB storage for book files, metadata, progress, reading sessions, notes, bookmarks, highlights, and settings.
- Select PDF or EPUB text to save a colored highlight, optionally add a comment to the passage, write page notes, and bookmark individual locations.
- The Saved view searches annotations, filters by kind, and exports TXT directly or PDF through the browser print/save dialog.
- Book Information includes a per-book Reading Journal that can be sorted chronologically or by page and accepts standalone book notes.
- PDF rendering, page navigation, manual zoom, and double-tap zoom with PDF.js via react-pdf.
- EPUB rendering with epub.js, adjustable text size, and double-tap text zoom.
- A non-blocking first-visit home-screen invitation uses the browser install prompt where available and provides platform instructions otherwise. Dismissal is stored per browser, and Settings keeps an Install App shortcut for later.
- App themes automatically set reader colors; a manual reader color stays selected until the app theme changes again.
- Daily reading-goal progress from local-date sessions, with open sessions split at midnight.
- Activity totals for reading time, completed books, pages advanced from saved positions onward, and average reading time per active day. Page tracking starts from zero for existing books; averages use days with recorded reading sessions.
- PWA manifest and service worker precaching.

## Known limitations to address next
- PDF night/dark appearance currently uses a basic visual filter; diagrams and scanned pages may not invert cleanly.
- EPUB font-size control needs to be connected to epub.js rendition themes.
- Reading-time accounting is intentionally conservative and needs further lifecycle testing on mobile browsers.
- Storage estimates are browser-reported, not guarantees; proactive low-storage warnings are not implemented.
- PDF/EPUB text search, robust metadata/cover extraction, streak history, and backup/export of the library are not implemented yet. PDF export from Saved prints annotations only.
- Validate on real iOS Safari/PWA and Android Chrome devices before treating as production-ready.

This is a working development foundation. The architecture goal and known limitations above distinguish planned work from features currently implemented; device behavior still needs validation on real iOS Safari/PWA and Android Chrome.
