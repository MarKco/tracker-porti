'use strict';

// Pauses an external source that keeps failing. New ships are looked up on every
// source; when one blocks us (403/429) or stops answering, carrying on is useless
// load and prolongs the ban. "Ship not found" is an answer, not a failure: callers
// report it as a success.
//
// Shared by enrichment.js (static details, every source) and fallback-mode.js
// (positions, ShipFinder/MyShipTracking), so a block seen by one stops the other.
// In memory only: a restart simply tries again.

const appLog = require('./app-log');

const WINDOW = 20; // outcomes considered on a source believed healthy
const PROBE_WINDOW = 5; // after a pause: a handful is enough to tell it still fails
const MAX_FAIL_RATIO = 0.8;
const BASE_PAUSE_MS = 60 * 60 * 1000;
const MAX_PAUSE_MS = 12 * 60 * 60 * 1000;

const sources = new Map(); // source → { outcomes: bool[], strikes, until }

function get(source) {
  let s = sources.get(source);
  if (!s) sources.set(source, (s = { outcomes: [], strikes: 0, until: 0 }));
  return s;
}

/** Epoch ms until which `source` is paused, or 0. */
function pausedUntil(source) {
  const { until } = get(source);
  return until > Date.now() ? until : 0;
}

/** Record one outcome; pauses the source when nearly all the recent ones failed. */
function report(source, ok, label = source) {
  const s = get(source);
  if (pausedUntil(source)) return; // a request already in flight when it tripped
  s.outcomes.push(ok);
  const size = s.strikes ? PROBE_WINDOW : WINDOW;
  if (s.outcomes.length > size) s.outcomes.splice(0, s.outcomes.length - size);
  if (s.outcomes.length < size) return;
  const failed = s.outcomes.filter((x) => !x).length;
  if (failed / size < MAX_FAIL_RATIO) {
    s.strikes = 0;
    return;
  }
  const pause = Math.min(BASE_PAUSE_MS * 2 ** s.strikes, MAX_PAUSE_MS);
  s.strikes++;
  s.outcomes = [];
  s.until = Date.now() + pause;
  appLog.warn('SCRAPE', appLog.t('scrape.source_paused', { source: label, failed, size, hours: pause / 3600000 }));
}

/** Paused sources, for the diagnostics panel: { source: ISO time }. */
function getPaused() {
  const out = {};
  for (const source of sources.keys()) {
    const until = pausedUntil(source);
    if (until) out[source] = new Date(until).toISOString();
  }
  return out;
}

module.exports = { pausedUntil, report, getPaused };
