'use strict';

// Black box for the database: one JSON line per event that can explain where the
// data went (boot, restore, backup, mass deletion, shutdown), in data/lifecycle.log.
//
// It exists because the live portal lost its database twice with nothing left to
// say why. The file sits in data/, next to backups/, so it survives anything that
// only removes data/db/ — and its own ABSENCE at boot is informative too: either a
// first install or a filesystem that does not persist across restarts. Every line
// also goes to the console, which hosting platforms keep outside the filesystem.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'data', 'lifecycle.log');
const MAX_BYTES = 1024 * 1024;

function record(event, data = {}) {
  const mb = (n) => Math.round(n / 1048576);
  const mem = process.memoryUsage();
  const line = JSON.stringify({
    ts: new Date().toISOString(), event, host: os.hostname(), pid: process.pid,
    upMin: Math.round(process.uptime() / 60), rssMB: mb(mem.rss), heapMB: mb(mem.heapUsed), ...data,
  });
  console.log(`[LIFECYCLE] ${line}`);
  try {
    // Trim to the newest half instead of rotating: one file is easier to hand over.
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_BYTES) {
      const s = fs.readFileSync(FILE, 'utf8').slice(-MAX_BYTES / 2);
      fs.writeFileSync(FILE, s.slice(s.indexOf('\n') + 1));
    }
    fs.appendFileSync(FILE, line + '\n');
  } catch (e) {
    console.error(`[LIFECYCLE] scrittura fallita: ${e.message}`);
  }
}

/** Events of previous runs, oldest first ([] when there is no trace of any). */
function read() {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

module.exports = { record, read, FILE };
