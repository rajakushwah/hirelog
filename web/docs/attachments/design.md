# Attachment storage

**Status:** Built
**Code:** `backend/app/storage.py`, `backend/app/routers/attachments.py`, `backend/app/filetypes.py`, `backend/app/backup.py`, `backend/app/offsite.py`

## Where files live

| Environment | Files | Details about each file |
|---|---|---|
| Railway | `/data/uploads/<user_id>/<attachment_id>` on the persistent volume (`HIRELOG_STORAGE_DIR`) | `attachments` table in `/data/hirelog.db` |
| Local development | `backend/data/uploads/` | `backend/data/hirelog.db` |
| Legacy Expo app | Emergent object storage, `hirelog/uploads/<user_id>/<attachment_id>.<ext>` | MongoDB `attachments` collection |

The storage key is built only from server-generated ids. The original file name is kept in the database for display and never used in a path. Keys are also checked against a strict pattern and must resolve inside the storage folder.

`/data` is mode 700 and owned by the app's non-root user; each file is written atomically (temporary file, fsync, rename) with mode 0600.

## Upload pipeline

1. **Size:** read in chunks and stopped at the plan's per-file limit (Free 5 MB, Pro 25 MB). The user's total storage limit is checked too (Free 50 MB, Pro 2 GB). Up to 100 attachments per interview round.
2. **Type:** detected from the file's content (`filetypes.detect`), never from the browser's Content-Type or the extension. Allowed: JPEG, PNG, GIF, WebP, HEIC, MP4, MOV, WebM, PDF, DOCX, XLSX, PPTX, TXT, MD, CSV. Anything else is 415.
3. **Images:** JPEG, PNG and WebP are re-encoded, which strips EXIF data (like GPS location) and breaks files that hide another format inside an image. Huge images are rejected.
4. **Stored** with a SHA-256 checksum, size, detected type and a cleaned file name.

## Downloads

- Only the owner can download (`owned_attachment` filters by user).
- Images, video and PDF open in the browser; everything else downloads as a file.
- Headers: `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, a sandboxed CSP for everything except PDF, `Cache-Control: private`, and an RFC 5987 encoded file name.

## Deletion

Deleting an attachment, round, application or account deletes the files too (`delete`, `delete_prefix`).

## Backups

- `hirelog backup <dir>` makes a database snapshot plus a tar of the uploads folder.
- If `HIRELOG_BACKUP_S3_BUCKET` and its keys are set, the server uploads a backup to that S3-compatible bucket every `HIRELOG_BACKUP_INTERVAL_HOURS` (default 24). Set a lifecycle rule on the bucket to delete old copies.
- **Without that bucket, the Railway volume is the only copy.** Losing the volume loses every attachment.

## Scaling later

`Storage` is a small interface (`put`, `get`, `path`, `delete`, `delete_prefix`). To run more than one server, or to move files off the volume, add an S3 or Cloudflare R2 implementation and serve downloads through short-lived signed URLs. The database rows don't need to change.

## Open questions

- Turn on off-site backups now (Cloudflare R2 has a free tier of 10 GB)?
- Virus scanning for uploaded documents (for example ClamAV) before sharing features are added?
