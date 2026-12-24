'use strict';

/**
 * Which backups survive rotation. `files` = [{ filename, size, mtime }], newest
 * first. Returns the Set to keep.
 *
 * Keeping only the newest N meant that after a data loss the periodic backups of
 * the emptied database evicted every good one within hours (minutes, in a crash
 * loop), before anyone could notice. So on top of those:
 *   - manual backups rotate on their own, automatic ones never evict them;
 *   - one automatic backup per day survives for `days`;
 *   - the newest backup at least half as big as the biggest one always survives,
 *     however old: if they suddenly shrink, the last full one stays.
 * Over `maxBytes` the oldest go first, never the newest nor the last full one.
 */
function selectToKeep(files, { newest, days, maxBytes = Infinity }) {
  const isManual = (f) => f.filename.startsWith('tracker-porti-manual');
  const autos = files.filter((f) => !isManual(f));
  const wanted = new Set([...autos.slice(0, newest), ...files.filter(isManual).slice(0, newest)]);
  const seenDays = new Set();
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const f of autos) {
    const day = new Date(f.mtime).toISOString().slice(0, 10);
    if (f.mtime >= since && !seenDays.has(day)) { seenDays.add(day); wanted.add(f); }
  }
  const biggest = Math.max(0, ...files.map((f) => f.size));
  const lastFull = files.find((f) => f.size >= biggest / 2);
  if (lastFull) wanted.add(lastFull);

  // The essential ones take their space first, then the others from the newest.
  const keep = new Set([files[0], lastFull].filter(Boolean));
  let bytes = [...keep].reduce((n, f) => n + f.size, 0);
  for (const f of files) {
    if (keep.has(f) || !wanted.has(f) || bytes + f.size > maxBytes) continue;
    bytes += f.size;
    keep.add(f);
  }
  return keep;
}

module.exports = { selectToKeep };
