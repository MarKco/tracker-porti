'use strict';

// The SQLite databases used to live at the project root (ais_data.db,
// heatmap_data.db). They now live under data/db/ to keep the root tidy. To make an
// in-place upgrade seamless, relocateDbFile() moves an existing old-location file
// (and its WAL/-shm sidecars) into the new location the first time the new version
// starts — before the DB is opened. It's a no-op once already migrated, or when
// there's nothing at the old path (fresh install / deploy restore).
//
// NOTE: backup bundles store DB *content*, not file paths, so export/import
// between an old-layout and a new-layout version already works regardless of where
// the files sit — this only adjusts the on-disk file location for an upgrade.

const fs = require('fs');
const path = require('path');

/** Move oldPath (+ its -wal) → newPath if newPath is absent and oldPath exists.
 *  Always ensures the new directory exists. Returns true if a move happened.
 *
 *  The WAL goes first and the main file last: the WAL can hold committed data not
 *  yet folded into the main file, and once newPath exists this never runs again,
 *  so an interruption in between must leave the main file still to be moved. A
 *  failure on either THROWS: carrying on would make SQLite create an empty
 *  database at newPath. */
function relocateDbFile(oldPath, newPath) {
  fs.mkdirSync(path.dirname(newPath), { recursive: true });
  if (fs.existsSync(newPath) || !fs.existsSync(oldPath)) return false;
  for (const suf of ['-wal', '']) {
    if (fs.existsSync(oldPath + suf)) moveFile(oldPath + suf, newPath + suf);
  }
  fs.rmSync(oldPath + '-shm', { force: true }); // rebuilt by SQLite on open
  console.log(`[DB] Database spostato in ${path.dirname(newPath)}/ (${path.basename(newPath)})`);
  return true;
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to); // same filesystem (project dir) → atomic, cheap
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // Cross-device: copy aside, then rename, so a partial copy never sits at `to`.
    fs.copyFileSync(from, `${to}.partial`);
    fs.renameSync(`${to}.partial`, to);
    fs.unlinkSync(from);
  }
}

module.exports = { relocateDbFile };
