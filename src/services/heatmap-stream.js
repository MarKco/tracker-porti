'use strict';

// GLOBAL COVERAGE HEATMAP — "mappa delle zone coperte".
//
// A single AIS WebSocket subscribed to the whole globe. Every position
// report's lat/lon is mapped to a fixed grid cell (floor(coord / GRID_DEG)) and
// that cell's in-memory counter is bumped, batch-flushed to the SEPARATE heatmap
// database (heatmap-db.js) every FLUSH_MS — NEVER one write per message: a
// worldwide subscription is a firehose (~100–300 msg/s, ~200–400 MB/h), so the
// hot path does only parse → increment-a-counter. We store NO vessel identity or
// position — only per-cell message counts + a last-seen timestamp.
//
// VISIBILITY: the map (current cells) is readable by ALL authenticated users.
// COLLECTION is an admin-only background task: an admin presses Start, the
// firehose runs in the BACKGROUND until an admin presses Stop — independent of
// who has the page open. The desired on/off state is persisted in the main DB
// `meta` table (key 'heatmap_collecting') and auto-resumes on server restart.
// Viewers (admins holding the live-stats SSE) only receive stats; they do NOT
// start or stop the firehose.
//
// OFF by default (HEATMAP_ENABLED=false): a world-sized box needs an Open Waters
// World plan. Already collected cells stay visible while collection is disabled.

const WebSocket = require('ws');

const db = require('../db');
const heatmapDb = require('../heatmap-db');
const appLog = require('./app-log');
const { broadcastLog } = require('../realtime');
const { keyAbuseReason, backoffDelay, closeSocket } = require('./ais-backoff');
const { traceKey } = require('./key-trace');
const { HEATMAP_API_KEY, HEATMAP_API_KEY_SOURCE, maskKey, HEATMAP, AIS_URL, AIS_USER_AGENT } = require('../config');

const GRID = HEATMAP.GRID_DEG;
const META_KEY = 'heatmap_collecting';

// Non-secret key fingerprint for logs (which key this stream uses → diagnose 429s).
// HEATMAP_API_KEY_SOURCE is null when no key is configured (feature inert).
const KEY_TAG = `${maskKey(HEATMAP_API_KEY)} (${HEATMAP_API_KEY_SOURCE || 'non configurata'})`;

// Pending per-cell deltas, keyed "latIdx:lonIdx". Drained to SQLite by the flush timer.
const cells = new Map();

// Open stats-SSE responses (admins viewing). Stats-only — NOT a collection trigger.
const viewers = new Set();

const s = {
  wsClient: null,
  active: false, // desired: we want a live connection
  reconnectTimer: null,
  heartbeatTimer: null,
  flushTimer: null,
  statsTimer: null,
  connectedAt: null,
  reconnectCount: 0,
  isFirstConnect: true,
  // Consecutive connections that closed having received ZERO messages — the
  // signature of a key on an already-connected account (per-account limit) or an
  // invalid key (opens, then 1006 with no error frame). Drives exponential
  // backoff + a clear diagnosis so a bad key can't hammer the provider every 5s.
  consecutiveFailures: 0,
  bytesReceived: 0,
  msgReceived: 0,
  lastError: null,
  lastErrorAt: null,
  abuseReason: null, // human reason when the last failure is a key over-use (429) problem
  lastSample: null, // { t, bytes, msgs } rolling sample for instantaneous rate
  disconnectedSince: null, // epoch ms since the last time we lost a HEALTHY connection (null when healthy/inactive) — see getConnTrouble
  reconnectLog: [], // epoch ms of recent reconnect-scheduled events (bounded) — flapping detection, see getConnTrouble
};

function isEnabled() {
  return !!HEATMAP_API_KEY;
}

/** Desired collection state persisted across restarts (main DB meta). */
function isCollectingDesired() {
  return db.getMeta(META_KEY) === '1';
}

// ── Connection ───────────────────────────────────────────────────────────────

function connect() {
  if (s.wsClient || !isEnabled()) return;
  s.active = true;
  // Reset HERE, before the socket even opens — not in the 'open' handler. The
  // close handler below reads msgReceived to decide "did the PREVIOUS session
  // deliver data?" for backoff purposes. If the reconnection attempt is itself
  // rejected (503, socket hang up) before 'open' ever fires, msgReceived still
  // held the last session's count, so close saw "all fine" and backoff never
  // escalated past 5s — an infinite fast-reconnect loop into a bad key/account.
  s.bytesReceived = 0;
  s.msgReceived = 0;
  traceKey(HEATMAP_API_KEY, 'heatmap', 'WS_OPEN', { riconnessione: s.reconnectCount });
  // Bind every handler to THIS socket instance and guard on it (same pattern as
  // ais-stream.js/ship-follow.js): an error→close sequence firing on a socket
  // that a newer connect() has already superseded must never mutate the shared
  // state of the current one — that race orphaned a still-open socket while a
  // second one took its place, permanently wasting one of the account's
  // connection slots.
  const ws = new WebSocket(AIS_URL, { headers: { 'User-Agent': AIS_USER_AGENT } });
  s.wsClient = ws;

  ws.on('open', () => {
    if (s.wsClient !== ws) return;
    traceKey(HEATMAP_API_KEY, 'heatmap', 'OPEN_OK');
    console.log('[AIS:heatmap] Stream globale connesso');
    s.connectedAt = Date.now();
    s.lastSample = { t: Date.now(), bytes: 0, msgs: 0 };
    if (s.isFirstConnect) s.isFirstConnect = false;
    else s.reconnectCount++;

    const sub = {
      APIKey: HEATMAP_API_KEY,
      BoundingBoxes: [HEATMAP.WORLD_BOX],
      FilterMessageTypes: HEATMAP.MSG_TYPES,
    };
    s.wsClient.send(JSON.stringify(sub));
    traceKey(HEATMAP_API_KEY, 'heatmap', 'SUBSCRIBE');
    s.abuseReason = null;
    appLog.warn('HEATMAP', 'Mappa zone coperte: stream AIS mondiale AVVIATO', {
      riconnessione: s.reconnectCount,
      key: KEY_TAG,
    });
    broadcastLog(
      db.insertLog({
        method: 'AIS',
        path: '/ais/heatmap/connect',
        status: 200,
        duration_ms: 0,
        response_body: `[heatmap] Connesso a Open Waters AIS | key: ${KEY_TAG} | bounding box: mondiale | tipi: ` + HEATMAP.MSG_TYPES.join(','),
      })
    );

    s.heartbeatTimer = setInterval(() => {
      const upSec = Math.round((Date.now() - s.connectedAt) / 1000);
      broadcastLog(
        db.insertLog({
          method: 'AIS',
          path: '/ais/heatmap/heartbeat',
          status: s.msgReceived > 0 ? 200 : 204,
          duration_ms: 0,
          response_body: `[heatmap] Connesso da ${upSec}s | messaggi: ${s.msgReceived} | MB: ${(s.bytesReceived / 1e6).toFixed(1)} | celle pending: ${cells.size}`,
        })
      );
    }, 60000);
  });

  ws.on('message', (data) => {
    if (s.wsClient !== ws) return;
    s.bytesReceived += data.length || 0;
    let parsed;
    try {
      parsed = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (parsed.error) {
      s.lastError = String(parsed.error);
      s.lastErrorAt = new Date().toISOString();
      const abuse = keyAbuseReason(parsed.error);
      if (abuse) s.abuseReason = abuse;
      traceKey(HEATMAP_API_KEY, 'heatmap', 'API_ERROR', { error: s.lastError, ...(abuse ? { problema: abuse } : {}) });
      appLog.error('HEATMAP', 'Errore API Open Waters (heatmap)', { error: s.lastError, key: KEY_TAG, ...(abuse ? { problema: abuse } : {}) });
      broadcastLog(
        db.insertLog({ method: 'AIS', path: '/ais/heatmap/api-error', status: 401, duration_ms: 0, response_body: s.lastError })
      );
      return;
    }
    const lat = parsed.MetaData?.latitude;
    const lon = parsed.MetaData?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return;
    }
    // (0,0) "Null Island" — the classic GPS-not-fixed sentinel some upstream AIS
    // feeders emit instead of the proper ITU-R M.1371 invalid-position code
    // (91°/181°, already rejected above). A real vessel there is negligible next
    // to how often this exact point shows up as pure ingestion noise.
    if (lat === 0 && lon === 0) return;
    const latIdx = Math.floor(lat / GRID);
    const lonIdx = Math.floor(lon / GRID);
    const key = latIdx + ':' + lonIdx;
    const cell = cells.get(key);
    if (cell) cell.count++;
    else cells.set(key, { latIdx, lonIdx, count: 1 });
    s.msgReceived++;
  });

  ws.on('close', (code) => {
    if (s.wsClient !== ws) return; // a superseded socket closing; ignore
    traceKey(HEATMAP_API_KEY, 'heatmap', `CLOSE(${code})`, s.abuseReason ? { problema: s.abuseReason } : undefined);
    console.log(`[AIS:heatmap] Connessione chiusa (${code})`);
    clearInterval(s.heartbeatTimer);
    s.heartbeatTimer = null;
    const upSec = s.connectedAt ? Math.round((Date.now() - s.connectedAt) / 1000) : 0;
    broadcastLog(
      db.insertLog({
        method: 'AIS',
        path: '/ais/heatmap/disconnect',
        status: code || 0,
        duration_ms: 0,
        response_body: `[heatmap] Connessione chiusa (code ${code}) dopo ${upSec}s | key: ${KEY_TAG}${s.active ? ` — riconnessione${s.abuseReason ? ` — ${s.abuseReason}` : ''}` : ''}`,
      })
    );
    s.wsClient = null;
    if (s.active) {
      s.reconnectLog.push(Date.now());
      if (s.reconnectLog.length > 20) s.reconnectLog.shift();
      if (s.msgReceived === 0) {
        s.consecutiveFailures++;
        if (!s.disconnectedSince) s.disconnectedSince = Date.now();
      } else {
        s.consecutiveFailures = 0;
        s.disconnectedSince = null;
      }
      // Share the exponential backoff + 429 floor with the other two streams: a
      // 429/over-use failure (s.abuseReason set) raises the floor to
      // RECONNECT_429_DELAY_MS so we stop reconnecting INTO the provider's not-yet-freed
      // per-account slot — the very thing that produces a 429 loop on a key that is
      // actually fine and on its own account.
      const was429 = !!s.abuseReason;
      const delay = backoffDelay(s.consecutiveFailures, was429);
      // Only blame the key/account after 3 silent closes that are NOT 429s. A 429 is
      // a timing collision (we reconnected before the previous session was reaped),
      // not a shared/invalid key — saying "use a separate account" there is wrong
      // and alarming, especially now the key is confirmed on its own account.
      if (s.consecutiveFailures === 3 && !was429) {
        s.lastError =
          'Connessione chiusa subito senza dati ripetutamente: il token non è valido oppure il piano ' +
          'Open Waters non consente una sottoscrizione mondiale (serve il piano World).';
        s.lastErrorAt = new Date().toISOString();
        appLog.error('HEATMAP', s.lastError, { tentativi: s.consecutiveFailures });
      }
      traceKey(HEATMAP_API_KEY, 'heatmap', 'RECONNECT', { delaySec: Math.round(delay / 1000), tentativi: s.consecutiveFailures, ...(was429 ? { problema: s.abuseReason } : {}) });
      s.reconnectTimer = setTimeout(() => { s.reconnectTimer = null; connect(); }, delay);
    }
  });

  ws.on('error', (err) => {
    if (s.wsClient !== ws) return;
    console.error('[AIS:heatmap] WS error:', err.message);
    s.lastError = err.message;
    s.lastErrorAt = new Date().toISOString();
    const abuse = keyAbuseReason(err.message);
    if (abuse) s.abuseReason = abuse;
    traceKey(HEATMAP_API_KEY, 'heatmap', 'ERROR', { error: err.message, ...(abuse ? { problema: abuse } : {}) });
    appLog.error('HEATMAP', 'Errore WebSocket (heatmap)', { error: err.message, key: KEY_TAG, ...(abuse ? { problema: abuse } : {}) });
    broadcastLog(
      db.insertLog({ method: 'AIS', path: '/ais/heatmap/ws-error', status: 500, duration_ms: 0, response_body: err.message })
    );
    // Terminate and let THIS socket's 'close' handler run the single teardown +
    // reconnect path. Do NOT null s.wsClient here: keeping it set until close
    // blocks a concurrent connect() from opening a second socket in the gap, and
    // lets the (now-guarded) close handler still recognize this as the current
    // socket and actually schedule the reconnect.
    ws.terminate();
  });
}

// ── Flush ──────────────────────────────────────────────────────────────────────

function flush() {
  if (!cells.size) return;
  const now = new Date().toISOString();
  const batch = [];
  for (const c of cells.values()) batch.push({ latIdx: c.latIdx, lonIdx: c.lonIdx, count: c.count, lastSeen: now });
  cells.clear();
  try {
    heatmapDb.bumpCells(batch);
  } catch (e) {
    appLog.error('HEATMAP', 'Flush celle heatmap fallito', { error: e.message });
  }
}

// ── Collection control (admin) ──────────────────────────────────────────────────

/** Start background collection and persist the desired state. */
function startCollection() {
  if (!isEnabled()) return { ok: false, error: 'Raccolta mappa zone coperte disattivata (HEATMAP_ENABLED=false)' };
  db.setMeta(META_KEY, '1');
  s.consecutiveFailures = 0;
  s.lastError = null;
  s.abuseReason = null;
  if (!s.flushTimer) s.flushTimer = setInterval(flush, HEATMAP.FLUSH_MS);
  if (!s.wsClient && !s.reconnectTimer) connect();
  return { ok: true };
}

/** Stop collection, persist the desired state, tear the firehose down + final flush. */
function stopCollection() {
  db.setMeta(META_KEY, '0');
  s.active = false;
  s.disconnectedSince = null; // no longer desired-active: not an error state
  s.reconnectLog = [];
  clearTimeout(s.reconnectTimer);
  clearInterval(s.heartbeatTimer);
  s.reconnectTimer = null;
  s.heartbeatTimer = null;
  if (s.wsClient) {
    traceKey(HEATMAP_API_KEY, 'heatmap', 'CLOSE_GRACEFUL');
    closeSocket(s.wsClient); // close frame → free the per-account slot promptly
    s.wsClient = null;
  }
  clearInterval(s.flushTimer);
  s.flushTimer = null;
  flush();
  if (s.connectedAt) appLog.info('HEATMAP', 'Mappa zone coperte: stream FERMATO', { messaggi: s.msgReceived });
  s.connectedAt = null;
  return { ok: true };
}

/**
 * Safety sweep (run periodically): if NO user has been active within `windowMs`,
 * make sure the firehose is off — turn it off if it's still running. Prevents a
 * background collection left on from streaming forever when nobody is using the
 * app at all. Uses the same "online" signal as the admin page (a session touched
 * within the window). No-op when not collecting.
 */
function autoStopIfNoUsers(windowMs) {
  if (!(s.wsClient && s.active)) return;
  const cutoff = new Date(Date.now() - windowMs).toISOString();
  const online = db.getOnlineUserIds(cutoff);
  if (!online.length) {
    appLog.warn('HEATMAP', 'Nessun utente attivo: raccolta mappa zone coperte spenta automaticamente');
    stopCollection();
  }
}

/** Boot hook: resume collection if it was on (and the key is present). */
function resumeIfDesired() {
  if (isEnabled() && isCollectingDesired()) {
    appLog.info('HEATMAP', 'Mappa zone coperte: ripresa raccolta dopo riavvio');
    startCollection();
  }
}

// ── Viewers (stats SSE — admin only, stats-only) ─────────────────────────────────

function liveRates() {
  const now = Date.now();
  const prev = s.lastSample;
  let bps = 0;
  let mps = 0;
  if (prev) {
    const dt = (now - prev.t) / 1000;
    if (dt > 0) {
      bps = Math.max(0, (s.bytesReceived - prev.bytes) / dt);
      mps = Math.max(0, (s.msgReceived - prev.msgs) / dt);
    }
  }
  s.lastSample = { t: now, bytes: s.bytesReceived, msgs: s.msgReceived };
  return { bytesPerSec: bps, msgPerSec: mps };
}

function getLiveStats() {
  const rates = liveRates();
  const dbStats = heatmapDb.getStats();
  return {
    enabled: isEnabled(),
    collecting: !!s.wsClient && s.active,
    desired: isCollectingDesired(),
    viewers: viewers.size,
    uptimeSec: s.connectedAt ? Math.round((Date.now() - s.connectedAt) / 1000) : 0,
    reconnectCount: s.reconnectCount,
    consecutiveFailures: s.consecutiveFailures,
    gridDeg: GRID,
    bytesReceived: s.bytesReceived,
    msgReceived: s.msgReceived,
    pendingCells: cells.size,
    bytesPerSec: Math.round(rates.bytesPerSec),
    msgPerSec: Math.round(rates.msgPerSec),
    lastError: s.lastError,
    lastErrorAt: s.lastErrorAt,
    storedCells: dbStats.cells,
    totalMessages: dbStats.total,
    maxCellCount: dbStats.maxCount,
    firstSeen: dbStats.firstSeen,
    lastSeen: dbStats.lastSeen,
  };
}

function pushStats() {
  if (!viewers.size) return;
  const payload = 'data: ' + JSON.stringify(getLiveStats()) + '\n\n';
  for (const res of viewers) {
    try { res.write(payload); } catch { /* dead client; close handler drops it */ }
  }
}

function addViewer(res) {
  viewers.add(res);
  if (!s.statsTimer) s.statsTimer = setInterval(pushStats, HEATMAP.STATS_MS);
  try { res.write('data: ' + JSON.stringify(getLiveStats()) + '\n\n'); } catch { /* ignore */ }
}

function removeViewer(res) {
  viewers.delete(res);
  if (!viewers.size) {
    clearInterval(s.statsTimer);
    s.statsTimer = null;
  }
}

// Connection diagnostics for the AIS health panel (Settings → Diagnostica AIS).
// Mirrors the shape of ais-stream.getHealth / ship-follow.getHealth so the client
// can render the three streams uniformly. Does NOT touch s.lastSample (that rolling
// sample belongs to the admin live-stats SSE — see liveRates).
function getHealth() {
  const uptimeSec = s.connectedAt ? Math.round((Date.now() - s.connectedAt) / 1000) : 0;
  const msgPerMin = uptimeSec > 0 ? Math.round((s.msgReceived / uptimeSec) * 60) : null;
  return {
    area: 'heatmap',
    enabled: isEnabled(),
    keyTag: KEY_TAG,
    keySource: HEATMAP_API_KEY_SOURCE,
    connected: !!s.wsClient && s.active,
    desired: isCollectingDesired(),
    connectedAt: s.connectedAt ? new Date(s.connectedAt).toISOString() : null,
    uptimeSec,
    sessionFrames: s.msgReceived,
    sessionMessages: s.msgReceived,
    msgPerMin,
    reconnectCount: s.reconnectCount,
    consecutiveFailures: s.consecutiveFailures,
    lastAisError: s.lastError,
    lastAisErrorAt: s.lastErrorAt,
  };
}

// Cheap, synchronous connectivity signal for the outage banner (services/ais-uptime.js).
// See ship-follow.getConnTrouble for why we track `disconnectedSince` (sustained
// failure to hold a healthy connection) instead of message silence.
function getConnTrouble() {
  return { active: s.active, connected: !!s.wsClient, disconnectedSince: s.disconnectedSince, reconnectLog: s.reconnectLog };
}

/** Wipe all computed data (pending deltas + persisted cells). */
function reset() {
  cells.clear();
  const n = heatmapDb.clear();
  appLog.warn('HEATMAP', 'Dati mappa zone coperte azzerati', { celle: n });
  return n;
}

module.exports = {
  isEnabled,
  isCollectingDesired,
  startCollection,
  stopCollection,
  resumeIfDesired,
  autoStopIfNoUsers,
  addViewer,
  removeViewer,
  getLiveStats,
  getHealth,
  getConnTrouble,
  getCells: () => heatmapDb.getCells(),
  getCellsAgg: (opts) => heatmapDb.getCellsAgg(opts),
  reset,
  flush,
};
