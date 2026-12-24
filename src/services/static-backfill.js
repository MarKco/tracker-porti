'use strict';

// Static data (type, IMO, call sign, destination, size…) for ships heard on the
// stream. AISHub positions, i.e. most of the coverage outside the Nordics, reach
// the stream with almost no ShipStaticData: measured on Italian waters, 30 ships
// out of 617 had a type after 9 minutes. Without it the risk score and the
// type filters work blind. Open Waters' vessel snapshot does carry it, so we read
// that for the monitored areas and the followed ships and fill in rows we already
// have. It never creates ships, moves them or refreshes last_seen_at: presence
// and position stay the stream's job.

const db = require('../db');
const appLog = require('./app-log');
const stream = require('./ais-stream');
const { invalidateRiskCache } = require('./risk-score');
const { API_KEY, AIS_API_URL, AIS_USER_AGENT, AIS_MAX_MMSI, BBOX_PRESETS } = require('../config');

const TICK_MS = 60 * 1000;
const REFRESH_MS = 10 * 60 * 1000; // destination/draught/ETA change over a voyage
const TIMEOUT_MS = 30 * 1000;

let timer = null;
let running = false;
let lastRunAt = 0;
let lastNewShips = 0;
let failing = false;

function buildUrl() {
  const params = new URLSearchParams({ max_age: '30m', kind: 'vessel' });
  for (const key of stream.getSubscribedAreas()) {
    const [[aLat, aLon], [bLat, bLon]] = BBOX_PRESETS[key].box[0];
    params.append('bbox', [Math.min(aLat, bLat), Math.min(aLon, bLon), Math.max(aLat, bLat), Math.max(aLon, bLon)].join(','));
  }
  const followed = db.getAllFollowedPositions().map((sh) => sh.mmsi);
  if (followed.length) params.set('mmsi', followed.slice(0, AIS_MAX_MMSI || undefined).join(','));
  return params.has('bbox') || params.has('mmsi') ? `${AIS_API_URL}/v1/vessels?${params}` : null;
}

/** One pass. Returns the number of ships whose static data changed. */
async function run() {
  const url = buildUrl();
  if (!url) return 0;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${API_KEY}`, 'User-Agent': AIS_USER_AGENT, accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const changed = db.updateShipStatics((data.features || []).map((f) => f.properties));
  for (const mmsi of changed) invalidateRiskCache(mmsi);
  return changed.length;
}

async function tick() {
  if (running) return;
  const newShips = stream.getNewShipCount();
  if (newShips === lastNewShips && Date.now() - lastRunAt < REFRESH_MS) return;
  running = true;
  lastRunAt = Date.now();
  lastNewShips = newShips;
  try {
    await run();
    failing = false;
  } catch (e) {
    // Log the first failure only: this retries every few minutes.
    if (!failing) appLog.warn('AIS', appLog.t('ais.static_failed', { error: e.message }));
    failing = true;
  } finally {
    running = false;
  }
}

function init() {
  if (!timer) timer = setInterval(tick, TICK_MS);
}

module.exports = { init, run };
