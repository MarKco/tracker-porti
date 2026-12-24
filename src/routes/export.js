'use strict';

const express = require('express');
const archiver = require('archiver');
const { Readable } = require('stream');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const db = require('../db');
const heatmapDb = require('../heatmap-db');
const berths = require('../services/berths');
const stream = require('../services/ais-stream');
const appLog = require('../services/app-log');
const lifecycle = require('../lib/lifecycle');
const { state, areaForPoint, exportAreas, bboxSignature, BACKUP_INTERVAL_MIN, BACKUP_S3, MAX_UPLOAD_MB, syncAreasWithDb,
  DEFAULT_ADMIN_USERNAME, DEFAULT_ADMIN_EMAIL, DEFAULT_ADMIN_PASSWORD, SESSION_TTL_DAYS } = require('../config');
const { flattenObject, csvEscape } = require('../lib/csv');
const { selectToKeep } = require('../lib/retention');
const offsite = require('../services/offsite-backup');
const { streamUploadToFile } = require('../lib/upload-stream');
const { importAreasAndStart } = require('./areas');
const { exportSettings, applyImportedSettings } = require('./settings');
const { requireAdmin, setSessionCookie } = require('../middleware/session-auth');

const router = express.Router();

// Whole-DB export/backup/restore exposes every user's data and can overwrite the
// entire database — admin only. Scoped to this router's own paths (like
// logs.js/app-config.js do) instead of a path-less router.use(requireAdmin):
// this router is mounted last in routes/index.js, so an unscoped guard would
// turn any unmatched /api/* request that reaches this far into a 403
// "richiede amministratore" instead of Express's normal 404.
router.use(['/export', '/backup', '/backups', '/restore', '/bundle'], requireAdmin);

const BUNDLE_FORMAT = 'tracker-porti-bundle';
const BACKUP_DIR = path.join(__dirname, '..', '..', 'data', 'backups');
const MAX_BACKUPS = 5; // newest ones kept, per kind (auto / manual)
const DAILY_BACKUP_DAYS = 7; // plus one automatic per day for this many days
// Ceiling for the whole folder: on DigitalOcean App Platform a container that fills
// its few GiB of disk is destroyed, database included.
const BACKUPS_MAX_BYTES = 512 * 1024 * 1024;
// With an external copy the interval is also the most that can be lost with the disk.
const BACKUP_INTERVAL_MS = (offsite.isEnabled() ? Math.min(BACKUP_INTERVAL_MIN, BACKUP_S3.intervalMin) : BACKUP_INTERVAL_MIN) * 60 * 1000;
const UPLOAD_LIMIT_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ── Bundle container (format v2) ──────────────────────────────────────────────
// A bundle is a single portable file holding the DB + areas + settings. v2 is a
// streaming binary container so neither writing nor restoring ever holds the
// whole database in the (small, ~256 MB) V8 heap — the old v1 wrapped the DB as
// base64 inside one JSON string, costing ~3× the DB size and OOM-ing as the DB
// grows. Layout:
//   [4B magic "TPB2"][4B BE uint32 metaLen][metaLen B meta JSON][raw SQLite bytes]
// meta JSON = { format, version, exportedAt, label?, areas, settings }.
// Legacy v1 (JSON with base64 `db`) is still read on restore for backward compat.
const BUNDLE_MAGIC = 'TPB2';
// v3 extends v2 by appending the SEPARATE heatmap database after the main DB, each
// length-prefixed so both are extractable (the main DB can no longer be "read to
// EOF"). Layout:
//   [4B "TPB3"][4B metaLen][meta JSON][8B mainLen][main DB][8B hmLen][heatmap DB]
// v2/v1 bundles are still read on restore; they simply carry no heatmap section,
// so a restore from an old bundle leaves the current heatmap data untouched.
const BUNDLE_MAGIC_V3 = 'TPB3';
const COPY_CHUNK = 1 << 20; // 1 MB
const MAX_LEGACY_V1_BYTES = 100 * 1024 * 1024; // 100 MB — see readBundleHead

// Copy `srcPath[start..EOF]` to destPath synchronously, in bounded memory.
function copySliceSync(srcPath, start, destPath) {
  const inFd = fs.openSync(srcPath, 'r');
  const outFd = fs.openSync(destPath, 'w');
  try {
    const buf = Buffer.alloc(COPY_CHUNK);
    let pos = start;
    let n;
    while ((n = fs.readSync(inFd, buf, 0, buf.length, pos)) > 0) {
      fs.writeSync(outFd, buf, 0, n);
      pos += n;
    }
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
}

// Copy exactly `len` bytes of `srcPath` starting at `start` to destPath, bounded memory.
function copySliceRangeSync(srcPath, start, len, destPath) {
  const inFd = fs.openSync(srcPath, 'r');
  const outFd = fs.openSync(destPath, 'w');
  try {
    const buf = Buffer.alloc(COPY_CHUNK);
    let pos = start;
    let left = len;
    while (left > 0) {
      const want = Math.min(buf.length, left);
      const n = fs.readSync(inFd, buf, 0, want, pos);
      if (n <= 0) throw new Error(`backup troncato: mancano ${left} byte`);
      fs.writeSync(outFd, buf, 0, n);
      pos += n;
      left -= n;
    }
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
}

// Write a v3 bundle: header + meta, then the main DB and heatmap DB, each
// preceded by an 8-byte big-endian length. Streamed in 1 MB chunks (no buffering).
function writeBundleV3Sync(destPath, meta, mainDbPath, heatmapDbPath) {
  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');
  const header = Buffer.alloc(8);
  header.write(BUNDLE_MAGIC_V3, 0, 'ascii');
  header.writeUInt32BE(metaBuf.length, 4);
  const outFd = fs.openSync(destPath, 'w');
  try {
    fs.writeSync(outFd, header);
    fs.writeSync(outFd, metaBuf);
    for (const p of [mainDbPath, heatmapDbPath]) {
      const size = fs.statSync(p).size;
      const lenBuf = Buffer.alloc(8);
      lenBuf.writeBigUInt64BE(BigInt(size));
      fs.writeSync(outFd, lenBuf);
      const inFd = fs.openSync(p, 'r');
      try {
        const buf = Buffer.alloc(COPY_CHUNK);
        let n;
        while ((n = fs.readSync(inFd, buf, 0, buf.length, null)) > 0) fs.writeSync(outFd, buf, 0, n);
      } finally {
        fs.closeSync(inFd);
      }
    }
  } finally {
    fs.closeSync(outFd);
  }
}

function assertSqliteFile(dbPath) {
  const fd = fs.openSync(dbPath, 'r');
  try {
    const b = Buffer.alloc(16);
    const n = fs.readSync(fd, b, 0, 16, 0);
    if (n < 15 || b.toString('latin1', 0, 15) !== 'SQLite format 3') {
      throw new Error('database nel backup non valido');
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Inspect a bundle file's head. v2 → { version: 2, payload, dbStart } reading
// only the small header. Legacy → { version: 1, payload } parsing the whole JSON.
// `payload` carries .areas / .settings (and, for v1, the base64 .db).
function readBundleHead(bundlePath) {
  const fd = fs.openSync(bundlePath, 'r');
  let head;
  try {
    head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
  } finally {
    fs.closeSync(fd);
  }
  const magic = head.toString('ascii', 0, 4);
  if (magic === BUNDLE_MAGIC || magic === BUNDLE_MAGIC_V3) {
    const metaLen = head.readUInt32BE(4);
    if (metaLen <= 0 || metaLen > 50 * 1024 * 1024) throw new Error('intestazione backup non valida');
    const metaBuf = Buffer.alloc(metaLen);
    const mfd = fs.openSync(bundlePath, 'r');
    try {
      fs.readSync(mfd, metaBuf, 0, metaLen, 8);
    } finally {
      fs.closeSync(mfd);
    }
    let payload;
    try { payload = JSON.parse(metaBuf.toString('utf8')); } catch { throw new Error('intestazione backup non valida'); }
    if (magic === BUNDLE_MAGIC) {
      // v2: the main DB runs from here to EOF; no heatmap section.
      return { version: 2, payload, dbStart: 8 + metaLen };
    }
    // v3: [8B mainLen][main][8B hmLen][hm], read the length prefixes.
    const fd2 = fs.openSync(bundlePath, 'r');
    try {
      const lenBuf = Buffer.alloc(8);
      const mainLenOff = 8 + metaLen;
      fs.readSync(fd2, lenBuf, 0, 8, mainLenOff);
      const mainLen = Number(lenBuf.readBigUInt64BE());
      const mainStart = mainLenOff + 8;
      const hmLenOff = mainStart + mainLen;
      fs.readSync(fd2, lenBuf, 0, 8, hmLenOff);
      const hmLen = Number(lenBuf.readBigUInt64BE());
      const hmStart = hmLenOff + 8;
      return { version: 3, payload, dbStart: mainStart, mainLen, hmStart, hmLen };
    } finally {
      fs.closeSync(fd2);
    }
  }
  // Legacy v1: the whole file is JSON with a base64 `db` — recognizable by its
  // first byte ('{'), unlike a v2/v3 bundle. A file with neither a recognized
  // magic nor a JSON-looking start (e.g. a truncated/corrupted .tpbk whose
  // header got mangled) must NOT fall into a full-file read-as-JSON: on a
  // multi-hundred-MB file that would OOM right on the boot path meant to
  // recover from a wiped DB. A size cap on top guards a genuinely JSON-shaped
  // but oversized/corrupt file.
  if (head[0] !== 0x7b /* '{' */) throw new Error('formato backup non riconosciuto');
  const { size } = fs.statSync(bundlePath);
  if (size > MAX_LEGACY_V1_BYTES) throw new Error('backup legacy troppo grande per essere letto in memoria');
  let payload;
  try { payload = JSON.parse(fs.readFileSync(bundlePath, 'utf8')); } catch { throw new Error('formato backup non valido'); }
  if (!payload || payload.format !== BUNDLE_FORMAT) throw new Error('formato backup non valido');
  return { version: 1, payload };
}

// Write the bundle's embedded main SQLite DB to destDb, validating the magic header.
function extractBundleDb(bundlePath, head, destDb) {
  if (head.version === 3) {
    copySliceRangeSync(bundlePath, head.dbStart, head.mainLen, destDb);
  } else if (head.version === 2) {
    copySliceSync(bundlePath, head.dbStart, destDb);
  } else {
    if (!head.payload.db) throw new Error('database nel backup non valido');
    const buf = Buffer.from(head.payload.db, 'base64');
    fs.writeFileSync(destDb, buf);
  }
  assertSqliteFile(destDb);
}

// Extract the embedded heatmap DB (v3 only) to destDb. Returns false when the
// bundle carries no heatmap section (v1/v2, or an empty section).
function extractBundleHeatmap(bundlePath, head, destDb) {
  if (head.version !== 3 || !head.hmLen) return false;
  copySliceRangeSync(bundlePath, head.hmStart, head.hmLen, destDb);
  assertSqliteFile(destDb);
  return true;
}

// Restore the heatmap DB from a bundle if it carries one (best-effort: a heatmap
// import failure must never abort the main restore). Returns the restored cell
// count, or null when there was nothing to restore.
function restoreBundleHeatmap(bundlePath, head) {
  const tmp = path.join(os.tmpdir(), `tracker-porti-hm-restore-${process.pid}.db`);
  try {
    if (!extractBundleHeatmap(bundlePath, head, tmp)) return null;
    return heatmapDb.restoreFrom(tmp);
  } catch (e) {
    console.error(`[BUNDLE] Ripristino heatmap fallito: ${e.message}`);
    return null;
  } finally {
    fs.unlink(tmp, () => {});
  }
}

// ── Auto-backup helpers ───────────────────────────────────────────────────────

function listSavedBackups() {
  try {
    return fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('tracker-porti-') && (f.endsWith('.tpbk') || f.endsWith('.json')))
      .map((filename) => {
        const stat = fs.statSync(path.join(BACKUP_DIR, filename));
        return { filename, size: stat.size, mtime: stat.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function pruneOldBackups() {
  const files = listSavedBackups();
  const keep = selectToKeep(files, { newest: MAX_BACKUPS, days: DAILY_BACKUP_DAYS, maxBytes: BACKUPS_MAX_BYTES });
  for (const f of files) {
    if (keep.has(f)) continue;
    try { fs.unlinkSync(path.join(BACKUP_DIR, f.filename)); } catch { /* ignore */ }
  }
}

// Build the v3 meta blob (everything except the raw DB blobs). The heatmap entry
// is informational; the actual heatmap DB is appended after the main DB.
function bundleMeta(label) {
  let hm = null;
  try { const st = heatmapDb.getStats(); hm = { cells: st.cells, total: st.total }; } catch { /* ignore */ }
  return {
    format: BUNDLE_FORMAT,
    version: 3,
    exportedAt: new Date().toISOString(),
    ...(label ? { label } : {}),
    areas: exportAreas(),
    settings: exportSettings(),
    heatmap: hm,
  };
}

// Snapshot both databases to temp files and write a v3 bundle. Returns the temp
// paths so the caller can clean them up.
function writeBundle(destPath, label) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmpMain = path.join(os.tmpdir(), `tracker-porti-bundle-main-${ts}-${process.pid}.db`);
  const tmpHm = path.join(os.tmpdir(), `tracker-porti-bundle-hm-${ts}-${process.pid}.db`);
  try {
    db.backupTo(tmpMain);
    heatmapDb.backupTo(tmpHm);
    writeBundleV3Sync(destPath, bundleMeta(label), tmpMain, tmpHm); // streamed; DBs never enter the heap
  } finally {
    fs.unlink(tmpMain, () => {});
    fs.unlink(tmpHm, () => {});
  }
}

function createAndSaveBundle(label = 'auto') {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `tracker-porti-${label}backup-${ts}.tpbk`;
  const filePath = path.join(BACKUP_DIR, filename);
  // Written aside and renamed only when complete: a crash or a full disk midway
  // must not leave a truncated file that looks like the newest backup.
  const partial = `${filePath}.partial`;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  try {
    writeBundle(partial, label);
    fs.renameSync(partial, filePath);
  } catch (e) {
    fs.rmSync(partial, { force: true });
    lifecycle.record('backup_failed', { label, error: e.message });
    throw e;
  }
  pruneOldBackups();
  const { mtimeMs, size } = fs.statSync(filePath);
  lifecycle.record('backup', { file: filename, size, stats: db.contentStats() });
  if (db.fileWasReplaced()) {
    lifecycle.record('db_file_replaced', { path: db.DB_PATH });
    appLog.error('DB', `Il file del database è stato cancellato o sostituito dall'esterno mentre l'app girava (${db.DB_PATH}): i dati attuali sono salvi solo nel backup ${filename}`);
  }
  offsite.upload(filePath); // in the background; failures are logged there
  return { filename, mtime: mtimeMs, size };
}

// Automatic backup (periodic, at boot, at shutdown). Skipped when there is nothing
// to save, or — for the boot/shutdown ones — when the newest backup is only
// minutes old, so a crash loop doesn't rotate the history away.
const RECENT_BACKUP_MS = 10 * 60 * 1000;
function autoBackup({ skipIfRecent = false } = {}) {
  if (db.isEmptyContent(db.contentStats())) {
    lifecycle.record('backup_skipped', { reason: 'database vuoto' });
    return null;
  }
  const newest = listSavedBackups()[0];
  if (skipIfRecent && newest && Date.now() - newest.mtime < RECENT_BACKUP_MS) return null;
  return createAndSaveBundle('auto');
}

// Safety copy taken before a user-requested restore replaces everything. A restore
// must not be blocked by a full disk, so a failure here is logged, not thrown.
function backupBeforeRestore() {
  try { autoBackup(); } catch (e) { appLog.error('BACKUP', appLog.t('backup.auto_failed', { error: e.message })); }
}

// Opens an extracted backup read-only and reports what it holds. Throws when it is
// corrupt, so the caller can move on to an older one.
function inspectDb(file) {
  const src = new DatabaseSync(file, { readOnly: true });
  try {
    const check = src.prepare('PRAGMA quick_check(1)').get();
    if (Object.values(check)[0] !== 'ok') throw new Error(`database danneggiato: ${Object.values(check)[0]}`);
    const n = (t) => {
      try { return src.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch { return 0; } // table absent in old backups
    };
    return { ships: n('ships'), readings: n('readings'), events: n('port_events'), users: n('users'), areas: n('areas') };
  } finally {
    src.close();
  }
}

// Restore ONLY the database from the most recent saved backup. Used at startup
// when the .db file was wiped by a deploy. Areas (bounding-boxes.json) and
// settings (local.properties) survive a deploy as plain files, so they are left
// as-is — restoring them from an older backup could regress current config.
// Returns { filename, counts } or null when no backup is available; throws only
// if EVERY saved backup (newest to oldest) fails to restore.
//
// Tries the most recent first, but doesn't stop there: if the last automatic
// backup was written during a crash or with a full disk (truncated/corrupt
// header), the older ones are otherwise-healthy backups that would never be
// tried, and a deploy would come up with an empty database — silently losing
// every user's history on the exact path meant to prevent that.
//
// An EMPTY backup is a valid file but restoring it is the same loss: it is skipped
// in favour of an older one with data, and used only if there is nothing else.
function restoreDbFromLatestBackup() {
  const backups = listSavedBackups();
  if (!backups.length) return null;

  const errors = [];
  let empty = null;
  // The last round retries the newest empty one, when no backup holds any data.
  for (const { filename, evenIfEmpty } of [...backups, { evenIfEmpty: true }]) {
    if (evenIfEmpty && !empty) break;
    const name = filename || empty;
    const r = tryRestore(name, evenIfEmpty, errors);
    if (r === 'empty') empty = empty || name;
    else if (r) return r;
  }
  throw new Error(`nessun backup ripristinabile tra ${backups.length}: ${errors.join(' | ')}`);
}

/**
 * Boot restore: local backups first, then the external copy. Returns
 *   { outcome: 'restored', filename, source }   data is back
 *   { outcome: 'none' }                         no backup anywhere: first install, or
 *                                               a wiped disk without external copy
 *   { outcome: 'failed', error }                backups exist, none could be used
 *   { outcome: 'unreachable', error }           can't tell what the storage holds
 */
async function restoreAtBoot() {
  let error = null;
  try {
    const r = restoreDbFromLatestBackup();
    // An empty local backup is no reason to ignore the external copy.
    if (r && (!offsite.isEnabled() || !db.isEmptyContent(db.contentStats()))) return { outcome: 'restored', source: 'locale', ...r };
  } catch (e) {
    error = e.message;
  }
  if (!offsite.isEnabled()) return error ? { outcome: 'failed', error } : { outcome: 'none' };

  let remote = null;
  for (let attempt = 1; !remote; attempt++) {
    try {
      remote = await offsite.list();
    } catch (e) {
      lifecycle.record('offsite_list_failed', { attempt, error: e.message });
      if (attempt === 5) return { outcome: 'unreachable', error: e.message };
      await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
  const errors = [];
  for (const f of remote) {
    let name;
    try {
      name = await offsite.download(f, BACKUP_DIR);
    } catch (e) {
      errors.push(`${f.filename}: ${e.message}`);
      continue;
    }
    const r = tryRestore(name, false, errors);
    if (r && r !== 'empty') {
      // The disk was wiped, so the settings kept in local.properties went too.
      try {
        const { payload } = readBundleHead(path.join(BACKUP_DIR, name));
        if (payload.settings) applyImportedSettings(payload.settings);
      } catch (e) {
        appLog.warn('RESTORE', `Impostazioni non ripristinate: ${e.message}`);
      }
      return { outcome: 'restored', source: 'copia esterna', ...r };
    }
    fs.rmSync(path.join(BACKUP_DIR, name), { force: true });
  }
  if (errors.length || error) return { outcome: 'failed', error: [error, ...errors].filter(Boolean).join(' | ') };
  return { outcome: 'none' };
}

// Returns the restore result, 'empty' when skipped for holding no data, or null on
// failure (recorded in `errors`).
function tryRestore(filename, evenIfEmpty, errors) {
  const filePath = path.join(BACKUP_DIR, filename);
  const tmp = path.join(os.tmpdir(), `tracker-porti-autorestore-${process.pid}.db`);
  try {
    const head = readBundleHead(filePath);
    extractBundleDb(filePath, head, tmp); // v2: streamed slice; v1: base64 decode
    const stats = inspectDb(tmp);
    if (db.isEmptyContent(stats) && !evenIfEmpty) {
      lifecycle.record('restore_skipped_empty', { file: filename, stats });
      return 'empty';
    }
    const counts = db.restoreFrom(tmp);
    // v3 bundles also carry the heatmap DB — restore it too (deploys wipe its file).
    const heatmapCells = restoreBundleHeatmap(filePath, head);
    return { filename, counts, heatmapCells };
  } catch (e) {
    errors.push(`${filename}: ${e.message}`);
    lifecycle.record('restore_failed', { file: filename, error: e.message });
    appLog.error('RESTORE', `Backup non ripristinabile, provo il precedente: ${filename} — ${e.message}`);
    return null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// After any DB restore the moorings/berths tables may be stale: an older backup
// (pre-berths schema) has no such tables, so restoreFrom leaves the current ones
// untouched — pointing at data that no longer exists. Rebuild them so the
// overlay matches the restored database immediately (manual berths are kept).
//
// counts: the per-table row counts returned by restoreFrom. If the backup had a
// moorings table (counts.moorings is defined), `berths` was restored right
// alongside it (both in BACKUP_TABLES) — berth_id assignments are already
// internally consistent as of backup time, so the incremental recompute is not
// just enough but the CORRECT choice: it leaves the restored clustering alone
// and only evaluates whatever's genuinely new since the backup (normally
// nothing, since deploy = backup + immediate restore). Forcing a full rebuild
// here would be pure waste — discarding valid berth ids/geometry for no
// correctness gain, and paying the same "whole area history" cost the
// incremental recompute exists to avoid. For old backups without a moorings
// table there's nothing to preserve (everyone starts unclustered), so
// incremental's leftover-pool DBSCAN degenerates to the same one-time
// cluster-everything work a full rebuild would do anyway — no regression.
async function rebuildBerthsAfterRestore(counts = {}) {
  const skipSync = counts.moorings !== undefined;
  try {
    await berths.recomputeAll({ skipSync });
  } catch (e) {
    console.error(`[BERTHS] Ricalcolo post-restore fallito: ${e.message}`);
  }
}

// After ANY restore: reconcile the area catalog with the in-memory presets and
// re-home legacy global state (flags/follows/mutes/orphan areas/notifications)
// to the admin. Idempotent — handles importing an old pre-multi-user backup as
// well as a new bundle that already carries the per-user tables.
function rehomeAfterRestore() {
  try {
    // A restore replaced the users table with the backup's. Guarantee the built-in
    // admin still exists (an older backup may predate the users schema, or carry a
    // different admin set), so the instance is never left with no known login.
    db.seedDefaultAdmin({ username: DEFAULT_ADMIN_USERNAME, email: DEFAULT_ADMIN_EMAIL, password: DEFAULT_ADMIN_PASSWORD });
    const admin = db.findUserByLogin(DEFAULT_ADMIN_USERNAME);
    syncAreasWithDb(admin ? admin.id : null);
    if (admin) db.migrateMultiUser(admin.id);
  } catch (e) {
    console.error(`[RESTORE] Re-home multi-utente fallito: ${e.message}`);
  }
}

// A DB restore also replaces the sessions table, so the operator who launched the
// restore loses their session and would be locked out until the next login. Mint a
// fresh session (as themselves if their account survived the restore, else as the
// re-seeded admin) and set the cookie so they stay authenticated.
function reissueSession(req, res) {
  try {
    const uname = req.realUser && req.realUser.username;
    let u = uname ? db.findUserByLogin(uname) : null;
    if (!u || u.role !== 'admin') u = db.findUserByLogin(DEFAULT_ADMIN_USERNAME);
    if (!u) return;
    const sid = db.createSession(u.id, {
      ttlMs: SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    setSessionCookie(res, sid);
  } catch (e) {
    console.error(`[RESTORE] Riemissione sessione fallita: ${e.message}`);
  }
}

function startAutoBackup() {
  // Leftovers of a process killed mid-write (another instance may be writing now).
  for (const f of fs.readdirSync(BACKUP_DIR).filter((n) => n.endsWith('.partial'))) {
    const p = path.join(BACKUP_DIR, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 60 * 60 * 1000) fs.unlinkSync(p); } catch { /* ignore */ }
  }
  const run = (opts, okMsg, failMsg) => {
    try {
      const r = autoBackup(opts);
      if (r) appLog.info('BACKUP', appLog.t(okMsg), { file: r.filename, sizeKB: Math.round(r.size / 1024) });
    } catch (e) {
      appLog.error('BACKUP', appLog.t(failMsg, { error: e.message }));
    }
  };
  setTimeout(() => run({ skipIfRecent: true }, 'backup.auto_initial', 'backup.auto_initial_failed'), 30000);
  setInterval(() => run({}, 'backup.auto_created', 'backup.auto_failed'), BACKUP_INTERVAL_MS);
}

// Rows for one message type, oldest-batch-at-a-time (id DESC, same order as the
// old getAllByType), for the CSV export below. Bounded to CSV_EXPORT_BATCH rows
// in memory at once instead of the whole type's table.
const CSV_EXPORT_BATCH = 2000;
async function* rowsForType(type) {
  let beforeId = null;
  for (;;) {
    const rows = db.getByTypePage(type, beforeId, CSV_EXPORT_BATCH);
    if (!rows.length) return;
    for (const r of rows) yield r;
    beforeId = rows[rows.length - 1].id;
  }
}

// Reading columns + the flattened raw AIS payload for that type, as one flat object.
function flattenReading(r) {
  const base = {
    id: r.id,
    received_at: r.received_at,
    message_type: r.message_type,
    mmsi: r.mmsi,
    ship_name: r.ship_name,
    latitude: r.latitude,
    longitude: r.longitude,
    navigational_status: r.navigational_status,
    sog: r.sog,
    cog: r.cog,
    true_heading: r.true_heading,
  };
  try {
    const raw = JSON.parse(r.raw_json);
    const msgData = raw.Message?.[r.message_type] || {};
    Object.assign(base, flattenObject(msgData, ''));
  } catch {
    /* keep base columns only if raw payload is unparseable */
  }
  return base;
}

// CSV text for one type, as an async generator of lines: a header row (from a
// first pass over every row, to catch every key — a message type's shape is
// consistent in practice, but this stays exact) followed by one data row per
// reading, walked a second time. Two passes over the DB instead of one holding
// every row's flattened object at once, which is what actually exhausts a
// ~256MB heap on a large table.
async function* csvLinesForType(type) {
  const allKeys = new Set();
  for await (const r of rowsForType(type)) {
    Object.keys(flattenReading(r)).forEach((k) => allKeys.add(k));
  }
  const headers = Array.from(allKeys);
  yield headers.map((h) => csvEscape(h)).join(',') + '\n';
  for await (const r of rowsForType(type)) {
    const row = flattenReading(r);
    yield headers.map((h) => csvEscape(row[h] ?? '')).join(',') + '\n';
  }
}

// Stream a ZIP of one CSV per AIS message type.
router.get('/export', (req, res) => {
  const types = db.getDistinctTypes();
  if (types.length === 0) {
    return res.status(404).json({ error: 'No data to export' });
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="tracker-porti-export-${ts}.zip"`);

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.pipe(res);

  for (const type of types) {
    if (!db.getByTypePage(type, null, 1).length) continue;
    archive.append(Readable.from(csvLinesForType(type)), { name: `${type}.csv` });
  }

  archive.finalize();
});

// Download a consistent snapshot of the whole SQLite database (single .db file).
router.get('/backup', (req, res) => {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmp = path.join(os.tmpdir(), `tracker-porti-backup-${ts}-${process.pid}.db`);
  try {
    db.backupTo(tmp);
  } catch (e) {
    return res.status(500).json({ error: `Backup fallito: ${e.message}` });
  }
  res.download(tmp, `tracker-porti-backup-${ts}.db`, (err) => {
    fs.unlink(tmp, () => {});
    if (err && !res.headersSent) res.status(500).end();
  });
});

// Replace the whole database with an uploaded backup (.db) file.
// The raw file is sent as the request body (application/octet-stream), streamed
// straight to a temp file (see lib/upload-stream) instead of buffered in the heap.
router.post('/restore', async (req, res) => {
  const tmp = path.join(os.tmpdir(), `tracker-porti-restore-${process.pid}-${Date.now()}.db`);
  let ok;
  try {
    ok = await streamUploadToFile(req, res, tmp, UPLOAD_LIMIT_BYTES);
  } catch (e) {
    fs.unlink(tmp, () => {});
    return res.status(400).json({ error: `Upload fallito: ${e.message}` });
  }
  if (!ok) return; // response already sent (oversized or aborted upload)
  if (!fs.existsSync(tmp) || !fs.statSync(tmp).size) {
    return res.status(400).json({ error: 'Nessun file ricevuto' });
  }
  // SQLite files start with the 16-byte magic header "SQLite format 3\0".
  const head = Buffer.alloc(15);
  const fd = fs.openSync(tmp, 'r');
  fs.readSync(fd, head, 0, 15, 0);
  fs.closeSync(fd);
  if (head.toString('latin1') !== 'SQLite format 3') {
    fs.unlink(tmp, () => {});
    return res.status(400).json({ error: 'Il file caricato non è un database SQLite valido' });
  }

  try {
    backupBeforeRestore();
    const counts = db.restoreFrom(tmp);
    offsite.unblock();
    lifecycle.record('manual_restore', { from: 'upload .db', by: req.realUser.id, counts });
    // Righe importate da un DB pre-multi-area arrivano con area='' (default
    // colonna). Assegna l'area per coordinate (fallback area corrente) e
    // riconcilia eventuali righe mal-taggate, come fa l'avvio del server.
    db.tagLegacyArea(state.preset, areaForPoint);
    db.reconcileAreasByCoords(areaForPoint);
    db.setMeta('areas_sig', bboxSignature()); // reconciled now; skip the startup sweep
    await rebuildBerthsAfterRestore(counts);
    rehomeAfterRestore();
    reissueSession(req, res);
    // Reconcile live streams to the just-restored active set (start/stop so only
    // the monitorings active in the backup run).
    const resumed = stream.resumeActiveStreams({ defaultArea: state.preset });
    appLog.info('AIS', appLog.t('ais.streams_resumed', { count: resumed.length }), { count: resumed.length, aree: resumed });
    const total = Object.values(counts || {}).reduce((a, b) => a + b, 0);
    appLog.info('RESTORE', appLog.t('restore.db_from_upload'), { righe: total });
    res.json({ ok: true, counts });
  } catch (e) {
    appLog.error('RESTORE', appLog.t('restore.db_failed', { error: e.message }));
    res.status(400).json({ error: `Ripristino fallito: ${e.message}` });
  } finally {
    fs.unlink(tmp, () => {});
  }
});

// ── Full bundle (database + areas + settings) ─────────────────────────────────
// One self-contained file holding everything needed to recreate the app's state:
// the SQLite database, the area definitions and the settings toggles. Format v2
// is a streaming binary container (see writeBundleFileSync) so the multi-MB DB
// never enters the heap. Re-importable via POST /bundle/import (also reads the
// legacy v1 JSON-base64 bundles).

// Download the full bundle.
router.get('/bundle', (req, res) => {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const tmpBundle = path.join(os.tmpdir(), `tracker-porti-bundle-${ts}-${process.pid}.tpbk`);
  try {
    writeBundle(tmpBundle, null); // v3: main DB + heatmap DB, streamed
  } catch (e) {
    fs.unlink(tmpBundle, () => {});
    return res.status(500).json({ error: `Esportazione fallita: ${e.message}` });
  }
  res.download(tmpBundle, `tracker-porti-bundle-${ts}.tpbk`, (err) => {
    fs.unlink(tmpBundle, () => {});
    if (err && !res.headersSent) res.status(500).end();
  });
});

// Restore a full bundle: replaces the database, merges the areas and applies the
// settings. The raw file is sent as the request body (large: contains the whole
// DB), so it bypasses the global express.json() size limit. The upload is spooled
// to disk and the DB is streamed out of it — never base64-decoded into the heap.
router.post('/bundle/import', async (req, res) => {
  const tmpBundle = path.join(os.tmpdir(), `tracker-porti-bundle-upload-${process.pid}-${Date.now()}.tpbk`);
  const tmpDb = path.join(os.tmpdir(), `tracker-porti-bundle-restore-${process.pid}-${Date.now()}.db`);
  let ok;
  try {
    ok = await streamUploadToFile(req, res, tmpBundle, UPLOAD_LIMIT_BYTES);
  } catch (e) {
    fs.unlink(tmpBundle, () => {});
    return res.status(400).json({ error: `Upload fallito: ${e.message}` });
  }
  if (!ok) return; // response already sent (oversized or aborted upload)
  if (!fs.existsSync(tmpBundle) || !fs.statSync(tmpBundle).size) {
    return res.status(400).json({ error: 'Nessun file ricevuto' });
  }

  try {
    let head;
    try {
      head = readBundleHead(tmpBundle);
    } catch {
      return res.status(400).json({ error: 'File non valido: non è un backup completo di tracker-porti' });
    }
    const payload = head.payload || {};

    extractBundleDb(tmpBundle, head, tmpDb);
    backupBeforeRestore();
    const counts = db.restoreFrom(tmpDb);
    offsite.unblock();
    lifecycle.record('manual_restore', { from: 'upload bundle', by: req.realUser.id, counts });
    const heatmapCells = restoreBundleHeatmap(tmpBundle, head); // v3 only; null otherwise

    let areas = null;
    if (payload.areas) {
      try {
        areas = importAreasAndStart(payload.areas);
      } catch (e) {
        console.error(`[BUNDLE] Import aree fallito: ${e.message}`);
      }
    }
    // Tag/reconcile areas only after the imported definitions exist, so legacy
    // rows can be matched against the freshly merged bounding boxes.
    db.tagLegacyArea(state.preset, areaForPoint);
    db.reconcileAreasByCoords(areaForPoint);
    db.setMeta('areas_sig', bboxSignature()); // reconciled now; skip the startup sweep

    let settings = null;
    if (payload.settings) {
      try {
        settings = applyImportedSettings(payload.settings);
      } catch (e) {
        console.error(`[BUNDLE] Import impostazioni fallito: ${e.message}`);
      }
    }

    await rebuildBerthsAfterRestore(counts);
    rehomeAfterRestore();
    reissueSession(req, res);
    const resumed = stream.resumeActiveStreams({ defaultArea: state.preset });
    appLog.info('AIS', appLog.t('ais.streams_resumed', { count: resumed.length }), { count: resumed.length, aree: resumed });
    const total = Object.values(counts || {}).reduce((a, b) => a + b, 0);
    appLog.info('BUNDLE', appLog.t('bundle.imported'), { righe: total });
    res.json({ ok: true, counts, areas, settings, heatmapCells });
  } catch (e) {
    appLog.error('BUNDLE', appLog.t('bundle.import_failed', { error: e.message }));
    res.status(400).json({ error: `Importazione fallita: ${e.message}` });
  } finally {
    fs.unlink(tmpBundle, () => {});
    fs.unlink(tmpDb, () => {});
  }
});

// ── Auto-backup routes ────────────────────────────────────────────────────────

// List saved backups.
router.get('/backups', (req, res) => {
  res.json({ backups: listSavedBackups(), offsite: offsite.getStatus() });
});

// Manually trigger a bundle save to disk.
router.post('/backups/save', (req, res) => {
  try {
    const result = createAndSaveBundle('manual');
    appLog.info('BACKUP', appLog.t('backup.manual_saved'), { file: result.filename, sizeKB: Math.round(result.size / 1024) });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: `Salvataggio fallito: ${e.message}` });
  }
});

// Download a specific backup file.
router.get('/backups/:filename/download', (req, res) => {
  const filename = path.basename(req.params.filename);
  if (!/^tracker-porti-(auto|manual)backup-[\w-]+\.(tpbk|json)$/.test(filename)) {
    return res.status(400).json({ error: 'Nome file non valido' });
  }
  const filePath = path.join(BACKUP_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Backup non trovato' });
  res.download(filePath, filename);
});

// Selective restore from a saved backup. Body: { parts: ['db','areas','settings'] }.
router.post('/backups/:filename/restore', express.json({ limit: '10kb' }), async (req, res) => {
  const filename = path.basename(req.params.filename);
  if (!/^tracker-porti-(auto|manual)backup-[\w-]+\.(tpbk|json)$/.test(filename)) {
    return res.status(400).json({ error: 'Nome file non valido' });
  }
  const filePath = path.join(BACKUP_DIR, filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Backup non trovato' });

  const parts = req.body?.parts;
  const VALID = new Set(['db', 'areas', 'settings']);
  if (!Array.isArray(parts) || parts.length === 0 || !parts.every((p) => VALID.has(p))) {
    return res.status(400).json({ error: 'Parti non valide. Usa: db, areas, settings' });
  }

  let head;
  try {
    head = readBundleHead(filePath);
  } catch (e) {
    return res.status(400).json({ error: `File non leggibile: ${e.message}` });
  }
  const payload = head.payload || {};

  const tmp = path.join(os.tmpdir(), `tracker-porti-backup-restore-${process.pid}.db`);
  try {
    let counts = null;
    let areas = null;
    let settings = null;

    let heatmapCells = null;
    if (parts.includes('db')) {
      extractBundleDb(filePath, head, tmp);
      heatmapCells = restoreBundleHeatmap(filePath, head); // heatmap rides with the db part
      backupBeforeRestore(); // last: its rotation may delete `filename` itself
      counts = db.restoreFrom(tmp);
      offsite.unblock();
    lifecycle.record('manual_restore', { from: filename, by: req.realUser.id, counts });
    }

    if (parts.includes('areas') && payload.areas) {
      try { areas = importAreasAndStart(payload.areas); } catch (e) {
        console.error(`[BACKUP] Import aree: ${e.message}`);
      }
    }

    if (parts.includes('db') || parts.includes('areas')) {
      db.tagLegacyArea(state.preset, areaForPoint);
      db.reconcileAreasByCoords(areaForPoint);
      db.setMeta('areas_sig', bboxSignature()); // reconciled now; skip the startup sweep
    }
    if (parts.includes('db')) await rebuildBerthsAfterRestore(counts);
    if (parts.includes('db') || parts.includes('areas')) {
      rehomeAfterRestore();
      if (parts.includes('db')) reissueSession(req, res); // sessions table only replaced with the db part
      const resumed = stream.resumeActiveStreams({ defaultArea: state.preset });
      appLog.info('AIS', appLog.t('ais.streams_resumed', { count: resumed.length }), { count: resumed.length, aree: resumed });
    }

    if (parts.includes('settings') && payload.settings) {
      try { settings = applyImportedSettings(payload.settings); } catch (e) {
        console.error(`[BACKUP] Import impostazioni: ${e.message}`);
      }
    }

    res.json({ ok: true, counts, areas, settings, heatmapCells });
  } catch (e) {
    res.status(400).json({ error: `Ripristino fallito: ${e.message}` });
  } finally {
    fs.unlink(tmp, () => {});
  }
});

module.exports = router;
module.exports.startAutoBackup = startAutoBackup;
module.exports.autoBackup = autoBackup;
module.exports.listSavedBackups = listSavedBackups;
module.exports.restoreAtBoot = restoreAtBoot;
