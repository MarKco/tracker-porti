'use strict';

// Proactive ship enrichment from external sources (VesselFinder / MarineTraffic).
// When a brand-new ship is detected on the AIS stream, the enabled sources are
// scraped *once* in the background so the risk score can use their data (flag,
// year built, home port) without waiting for someone to open the detail view.
// Fire-and-forget: failures are logged and never block ingestion.

const db = require('./../db');
const appLog = require('./app-log');
const { state, SCRAPE_NEG_CACHE_DAYS, AREA_SILENT_THRESHOLD_MIN } = require('../config');
const { invalidateRiskCache } = require('./risk-score');
const { crawlVesselFinder } = require('./scrapers/vesselfinder');
const { crawlMarineTraffic } = require('./scrapers/marinetraffic');
const { crawlShipfinder } = require('./scrapers/shipfinder');
const { crawlMyshiptracking } = require('./scrapers/myshiptracking');
const { crawlGfw } = require('./gfw');
const { GFW_TOKEN } = require('../config');
const breaker = require('./source-breaker');
const { classifyFailure } = require('./scrapers/http');

// Guards against duplicate concurrent fetches for the same ship+source.
const inFlight = new Set();

// Display name per source code, for log messages.
const SOURCE_NAME = { vf: 'VesselFinder', mt: 'MarineTraffic', sf: 'ShipFinder', mst: 'MyShipTracking', gfw: 'Global Fishing Watch' };
const sourceName = (s) => SOURCE_NAME[s] || s.toUpperCase();

// Skip a ship+source that is already cached OR that failed recently (negative
// cache) — so the backfill doesn't re-hammer VF/MT for vessels they don't know.
function alreadyResolved(mmsi, source) {
  return !!db.getScrapedData(mmsi, source) || db.hasRecentScrapeFailure(mmsi, source, SCRAPE_NEG_CACHE_DAYS);
}

// Did the SOURCE fail (block, timeout, server error, network), as opposed to
// answering that it doesn't know this ship?
function isSourceFailure(e) {
  const { isBlocked, isRateLimited } = classifyFailure(e);
  return isBlocked || isRateLimited || /HTTP (403|429|5\d\d)|timeout|timed out|deadline|ECONN|ENOTFOUND|EAI_AGAIN|socket|network/i.test(e.message);
}

async function fetchSource(ship, source) {
  // GFW needs an API token: without it, don't even attempt the call (and don't
  // record a negative-cache failure — it's a config gap, not a real miss).
  if (source === 'gfw' && !GFW_TOKEN) return;
  const key = `${ship.mmsi}:${source}`;
  if (inFlight.has(key)) return;
  if (alreadyResolved(ship.mmsi, source)) return;
  inFlight.add(key);
  try {
    if (source === 'vf') {
      const data = await crawlVesselFinder(ship.imo_number || ship.mmsi);
      db.setScrapedData(ship.mmsi, 'vf', data);
    } else if (source === 'sf') {
      // Cache the static fields only. The unique value — position — is captured
      // separately by the stale-follow re-acquire sweep / the manual button, not
      // here (a just-detected ship is already live on AIS, so its SF position adds
      // nothing and we avoid spurious "last known" markers).
      const { static: staticData } = await crawlShipfinder(ship.mmsi);
      db.setScrapedData(ship.mmsi, 'sf', staticData);
    } else if (source === 'mst') {
      // Same rationale as ShipFinder: cache static fields here; the unique value
      // (position) is captured by the stale-follow re-acquire sweep / manual button.
      const { static: staticData } = await crawlMyshiptracking(ship.mmsi);
      db.setScrapedData(ship.mmsi, 'mst', staticData);
    } else if (source === 'gfw') {
      const data = await crawlGfw(ship);
      if (!data.found) {
        // GFW simply has no record for this vessel (typical for merchant ships).
        // Treat like a VF/MT 404: negative-cache it so the backfill stops asking,
        // but it's not an error — just log a quiet note and skip caching.
        breaker.report(source, true);
        db.setScrapeFailure(ship.mmsi, source, 'non presente in GFW');
        appLog.info('GFW', appLog.t('gfw.not_found', { name: ship.ship_name || ship.mmsi }), { mmsi: ship.mmsi });
        return;
      }
      db.setScrapedData(ship.mmsi, 'gfw', data);
    } else {
      const { data, shipId } = await crawlMarineTraffic(ship);
      if (shipId && shipId !== ship.mt_ship_id) db.setMtShipId(ship.mmsi, shipId);
      db.setScrapedData(ship.mmsi, 'mt', data);
    }
    breaker.report(source, true);
    db.clearScrapeFailure(ship.mmsi, source); // success → drop any stale failure marker
    db.recordScrape(source, true); // diagnostics counter (Settings → Diagnostica AIS)
    invalidateRiskCache(ship.mmsi); // newly cached flag/year/home-port may shift the score
    appLog.info('SCRAPE', appLog.t('scrape.ok', { source: sourceName(source), name: ship.ship_name || ship.mmsi }), { mmsi: ship.mmsi, imo: ship.imo_number || null });
  } catch (e) {
    breaker.report(source, !isSourceFailure(e), sourceName(source));
    // Record the failure so the negative cache skips this ship until it expires.
    db.setScrapeFailure(ship.mmsi, source, e.message);
    db.recordScrape(source, false); // diagnostics counter

    console.error(`[ENRICH:${source}] ${ship.mmsi}: ${e.message}`);
    appLog.warn('SCRAPE', appLog.t('scrape.failed', { source: sourceName(source), name: ship.ship_name || ship.mmsi, error: e.message }), { mmsi: ship.mmsi });
  } finally {
    inFlight.delete(key);
  }
}

// fetchSource's own try/catch only covers the awaited crawl — a throw from the
// synchronous checks BEFORE it (alreadyResolved's DB reads: SQLITE_BUSY during a
// backup/restore/VACUUM) still rejects the promise it returns. Called
// fire-and-forget from the AIS hot path with no caller-side await, so on Node 22
// that unhandled rejection would kill the whole process. `.catch()` here is
// the backstop.
function catchFetch(ship, source) {
  return (e) => appLog.warn('SCRAPE', appLog.t('scrape.failed', { source: sourceName(source), name: ship.ship_name || ship.mmsi, error: e.message }), { mmsi: ship.mmsi });
}

// True when `ship`'s own last-known area is currently in silent fallback (see
// services/fallback-mode.js) — VF/MT add no position value (free tier has no
// coordinates) and carry the highest ban risk of the five sources (MT
// especially, via its Cloudflare TLS bypass), so scrape budget for a ship in a
// silent area goes to SF/MST position recovery instead. Deliberately per-ship/
// per-area, not a single global switch: a ship in a healthy area keeps normal
// VF/MT enrichment even while a DIFFERENT area is silent. Duplicates
// fallback-mode.js's own silence check (rather than calling into it) to avoid
// a load-time require cycle — fallback-mode.js's port-discovery sweep calls
// into this module (enrichNewShip) for ships it just discovered.
function isAreaSilentForShip(ship) {
  if (!ship.last_area) return false;
  const area = db.getArea(ship.last_area);
  if (!area || !area.fallback_enabled) return false;
  if (area.fallback_forced) return true;
  if (!area.last_ais_message_at) return true;
  const cutoff = Date.now() - AREA_SILENT_THRESHOLD_MIN * 60 * 1000;
  return new Date(area.last_ais_message_at).getTime() < cutoff;
}

// Requests to each source go out one at a time, spaced: subscribing to a new area
// surfaces hundreds of ships within a minute, and firing every lookup at once is
// what gets an IP banned — and holds hundreds of responses in memory together.
const SPACING_MS = 2000;
const MAX_QUEUED = 2000; // beyond this new ships wait for the detail view / next backfill
const queues = new Map(); // source → Set of mmsi

function enqueue(mmsi, source) {
  let q = queues.get(source);
  const idle = !q;
  if (idle) queues.set(source, (q = new Set()));
  if (q.size < MAX_QUEUED) q.add(mmsi);
  if (idle) drain(source, q).catch((e) => appLog.error('SCRAPE', `Coda ${sourceName(source)} interrotta: ${e.message}`));
}

const ENABLED = {
  vf: () => state.importVfData,
  mt: () => state.importMtData,
  sf: () => state.importSfData,
  mst: () => state.importMstData,
  gfw: () => state.importGfw && !!GFW_TOKEN,
};

async function drain(source, q) {
  try {
    for (const mmsi of q) { // a Set also yields the entries added meanwhile
      q.delete(mmsi);
      if (!ENABLED[source]()) continue; // switched off while queued
      const until = breaker.pausedUntil(source);
      if (until) { // keep the queue, resume when the pause is over
        q.add(mmsi);
        await new Promise((r) => setTimeout(r, until - Date.now()).unref());
        continue;
      }
      const ship = db.getShip(mmsi); // read now: by this time the IMO is often known
      if (!ship || alreadyResolved(mmsi, source)) continue;
      if ((source === 'vf' || source === 'mt') && isAreaSilentForShip(ship)) continue;
      await fetchSource(ship, source).catch(catchFetch(ship, source));
      await new Promise((r) => setTimeout(r, SPACING_MS));
    }
  } finally {
    queues.delete(source);
  }
}

/**
 * Trigger background enrichment for a newly-detected ship. Queries only the
 * sources the user enabled, and only when nothing is cached yet. Returns
 * immediately (fire-and-forget) — the AIS ingestion loop is never blocked.
 */
function enrichNewShip(mmsi) {
  for (const source of Object.keys(ENABLED)) if (ENABLED[source]()) enqueue(mmsi, source);
}

/**
 * Backfill enrichment for all ships seen in the last 7 days that have no
 * cached data for the given source. Called when the user enables VF or MT
 * after monitoring has already started. Staggered 2 s between fetches to
 * avoid hammering the scraper endpoints. Fire-and-forget.
 */
async function enrichAllExisting(source) {
  const ships = db.getRecentShips();
  console.log(`[ENRICH:${source}] Backfill started — ${ships.length} ships to check`);
  appLog.info('SCRAPE', appLog.t('scrape.backfill_started', { source: sourceName(source) }), { navi: ships.length });
  let queued = 0;
  for (const ship of ships) {
    if (alreadyResolved(ship.mmsi, source)) continue; // cached or recently failed
    queued++;
    enqueue(ship.mmsi, source);
  }
  console.log(`[ENRICH:${source}] Backfill queued ${queued} fetches`);
}

/**
 * Enrich only the ships *currently being monitored* — those active within the
 * AIS active window across the streamed areas — for the given source. Used when
 * GFW is toggled on: unlike enrichAllExisting (the 7-day fleet) this stays small
 * and current, touching just the vessels presently transmitting. Skips
 * already-cached/recently-failed ships and staggers requests 2 s apart.
 */
async function enrichActiveShips(source) {
  if (source === 'gfw' && !GFW_TOKEN) return; // no token → nothing to do
  const ships = db.getActiveShips(); // no area → all currently-active ships
  console.log(`[ENRICH:${source}] Active-only enrichment — ${ships.length} ships to check`);
  appLog.info('SCRAPE', appLog.t('scrape.backfill_started', { source: sourceName(source) }), { navi: ships.length });
  let queued = 0;
  for (const ship of ships) {
    if (alreadyResolved(ship.mmsi, source)) continue; // cached or recently failed
    queued++;
    enqueue(ship.mmsi, source);
  }
  console.log(`[ENRICH:${source}] Active-only enrichment queued ${queued} fetches`);
}

module.exports = { enrichNewShip, enrichAllExisting, enrichActiveShips };
