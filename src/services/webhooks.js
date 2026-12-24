'use strict';

// ── Outbound webhooks (per-user) ─────────────────────────────────────────────
// Each user can configure outbound webhooks that fire on the same events as
// their in-app/Telegram notifications, but POSTed to an arbitrary URL — for
// Slack, Discord, a SIEM, or any custom receiver. Per-user (like the Telegram
// link): a webhook only fires for events in the user's own areas.
//
// Stored as one JSON array in user_settings (key 'webhooks'), each entry:
//   { id, url, format: 'generic'|'slack'|'discord', events: string[],
//     secret?: string, enabled: boolean }
//
// Delivery is fire-and-forget (bounded timeout, no retry); a per-webhook secret
// adds an `X-Tracker-Signature: sha256=<hmac>` header so receivers can verify.

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const { URL } = require('url');
const db = require('../db');
const userPrefs = require('./user-prefs');
const appLog = require('./app-log');

const SETTING_KEY = 'webhooks';
const GROUP_EVENT_TYPES = [
  'group_area_add', 'group_area_remove', 'group_area_edit', 'group_follow_on', 'group_follow_off',
  'group_flag_on', 'group_flag_off', 'group_mute_on', 'group_mute_off',
  'group_seen_on', 'group_seen_off', 'group_charge_on', 'group_charge_off', 'group_charge_assign',
];
const EVENT_TYPES = ['high_risk', 'revisit', 'area_change', 'berth_new', 'berth_characterized', 'proximity', 'outage', ...GROUP_EVENT_TYPES];
const FORMATS = ['generic', 'slack', 'discord'];
// group_* event type → the per-category webhook master toggle that gates it
// (see user-prefs.js webhookNotifyGroup*). Checked in dispatch() BEFORE the
// per-webhook `events` filter below. The 7 pre-existing types are absent from
// this map and stay ungated, exactly as before this feature.
const GROUP_PREF_KEY = {
  group_area_add: 'webhookNotifyGroupArea', group_area_remove: 'webhookNotifyGroupArea',
  group_area_edit: 'webhookNotifyGroupArea',
  group_follow_on: 'webhookNotifyGroupFollow', group_follow_off: 'webhookNotifyGroupFollow',
  group_flag_on: 'webhookNotifyGroupFlag', group_flag_off: 'webhookNotifyGroupFlag',
  group_mute_on: 'webhookNotifyGroupMute', group_mute_off: 'webhookNotifyGroupMute',
  group_seen_on: 'webhookNotifyGroupSeen', group_seen_off: 'webhookNotifyGroupSeen',
  group_charge_on: 'webhookNotifyGroupCharge', group_charge_off: 'webhookNotifyGroupCharge',
  group_charge_assign: 'webhookNotifyGroupCharge',
};
const POST_TIMEOUT_MS = 8000;
const MAX_WEBHOOKS = 10;

// ── Storage ──────────────────────────────────────────────────────────────────
function load(userId) {
  const raw = db.getUserSettings(userId)[SETTING_KEY];
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((w) => w && typeof w === 'object' && w.id && w.url).map(normalize);
  } catch {
    return [];
  }
}
function save(userId, list) {
  db.setUserSetting(userId, SETTING_KEY, JSON.stringify(list || []));
}
function normalize(w) {
  return {
    id: String(w.id),
    url: String(w.url),
    format: FORMATS.includes(w.format) ? w.format : 'generic',
    events: Array.isArray(w.events) ? w.events.filter((e) => EVENT_TYPES.includes(e)) : [...EVENT_TYPES],
    secret: w.secret ? String(w.secret) : '',
    enabled: w.enabled !== false,
  };
}

// True when an IP address points at an internal/private/loopback/link-local
// target (SSRF). Normalizes IPv4-mapped IPv6 and blocks the cloud metadata range.
// This is the real enforcement point — the hostname string check below is only a
// fast UX pre-filter and is trivially bypassable (decimal/hex IPs, DNS rebinding).
const blocked = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3],
]) {
  blocked.addSubnet(addr, bits, 'ipv4');
}
// ::/96 covers unspecified, loopback and IPv4-compatible; 64:ff9b::/96 is NAT64.
for (const [addr, bits] of [['::', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  blocked.addSubnet(addr, bits, 'ipv6');
}
function isBlockedIp(ip) {
  const addr = String(ip || '').split('%')[0]; // drop an IPv6 zone id
  const fam = net.isIP(addr);
  if (!fam) return true; // not a valid IP literal → block
  // BlockList also matches IPv4-mapped IPv6, in any spelling (::ffff:7f00:1).
  return blocked.check(addr, fam === 4 ? 'ipv4' : 'ipv6');
}

// A dns.lookup drop-in for http(s).request that validates EVERY resolved address
// and refuses the connection if any is internal. Because getaddrinfo also resolves
// decimal/hex/octal IP forms, this catches http://2130706433/ etc., and because it
// runs at connect time it defeats DNS rebinding / TOCTOU (the check and the socket
// use the same resolution).
function guardedLookup(hostname, opts, cb) {
  const options = typeof opts === 'object' && opts ? opts : { family: opts || 0 };
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err);
    for (const a of addresses) {
      if (isBlockedIp(a.address)) return cb(new Error('SSRF: indirizzo interno/privato non consentito'));
    }
    if (options.all) return cb(null, addresses);
    const first = addresses[0];
    cb(null, first.address, first.family);
  });
}

// Reject obviously-internal targets to limit SSRF. Fast pre-filter for immediate
// UX feedback; the authoritative check is guardedLookup at request time. http/https only.
function validateUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return 'URL non valido';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Solo http/https';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // For hostnames the authoritative check is guardedLookup at connect time (it
  // resolves the name and rejects private IPs, defeating rebinding). Here only
  // reject obvious internal names and IP LITERALS that resolve to internal ranges
  // — isBlockedIp on a non-IP string returns true, so gate it on net.isIP(h).
  if (
    h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') ||
    (net.isIP(h) && isBlockedIp(h))
  ) {
    return 'Host interno/privato non consentito';
  }
  return null; // ok
}

// ── CRUD (used by the routes) ────────────────────────────────────────────────
function list(userId) {
  // Mask the secret (never echo it back) — report only whether one is set.
  return load(userId).map((w) => ({ id: w.id, url: w.url, format: w.format, events: w.events, enabled: w.enabled, hasSecret: !!w.secret }));
}
function add(userId, { url, format, events, secret, enabled }) {
  const err = validateUrl(url);
  if (err) throw new Error(err);
  const all = load(userId);
  if (all.length >= MAX_WEBHOOKS) throw new Error(`Massimo ${MAX_WEBHOOKS} webhook`);
  const id = crypto.randomBytes(6).toString('hex');
  const w = normalize({ id, url, format, events, secret, enabled });
  all.push(w);
  save(userId, all);
  return { id: w.id };
}
function update(userId, id, patch) {
  const all = load(userId);
  const w = all.find((x) => x.id === id);
  if (!w) return false;
  if (patch.url != null) {
    const err = validateUrl(patch.url);
    if (err) throw new Error(err);
    w.url = String(patch.url);
  }
  if (patch.format != null) w.format = FORMATS.includes(patch.format) ? patch.format : w.format;
  if (Array.isArray(patch.events)) w.events = patch.events.filter((e) => EVENT_TYPES.includes(e));
  if (patch.enabled != null) w.enabled = !!patch.enabled;
  if (patch.secret != null) w.secret = String(patch.secret); // '' clears it
  save(userId, all.map((x) => (x.id === id ? w : x)));
  return true;
}
function remove(userId, id) {
  const all = load(userId);
  const next = all.filter((x) => x.id !== id);
  if (next.length === all.length) return false;
  save(userId, next);
  return true;
}

// ── Payload shaping ──────────────────────────────────────────────────────────
function buildPayload(type, params) {
  // Generic: a flat, machine-friendly event (SIEM/custom). Spreads the same
  // params the in-app/Telegram path uses, plus a stable envelope.
  return { source: 'tracker-porti', event: type, ts: new Date().toISOString(), ...params };
}

function summaryLine(type, p) {
  const who = p.name || p.ship_name || (p.nameA && p.nameB ? `${p.nameA} ↔ ${p.nameB}` : p.mmsi) || '';
  const area = p.area ? ` · area ${p.area}` : '';
  const score = p.score != null ? ` · score ${p.score}` : '';
  const M = {
    high_risk: `🔴 High-risk vessel arriving: ${who}${area}${score}`,
    revisit: `🔁 Ship revisit: ${who}${area}${score}`,
    area_change: `↔️ Area change: ${who} → ${p.area}${p.fromArea ? ` (from ${p.fromArea})` : ''}${score}`,
    berth_new: `🛳️ New berth detected${area}`,
    berth_characterized: `🏷️ Berth characterised${area}${p.band ? ` · ${p.band}` : ''}`,
    proximity: `🚨 At-sea rendezvous: ${who}${area}${p.distM != null ? ` · ${p.distM} m` : ''}${p.durMin != null ? ` · ${p.durMin} min` : ''}`,
    outage: p.phase === 'end' ? '✅ AIS outage cleared' : `⚠️ AIS outage (no signal for ${p.min} min)`,
  };
  if (M[type]) return M[type];
  if (GROUP_PREF_KEY[type]) {
    const actor = p.actorName || '?';
    const target = p.ship_name || p.mmsi || p.area || '';
    return `👥 ${actor} — ${type.replace(/^group_/, '')}${target ? `: ${target}` : ''}`;
  }
  return `${type}: ${who}${area}`;
}

function bodyFor(format, type, params) {
  if (format === 'slack') return JSON.stringify({ text: summaryLine(type, params) });
  if (format === 'discord') return JSON.stringify({ content: summaryLine(type, params) });
  return JSON.stringify(buildPayload(type, params));
}

// ── Delivery ─────────────────────────────────────────────────────────────────
function post(webhook, type, params) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(webhook.url);
    } catch {
      return resolve(false);
    }
    const body = bodyFor(webhook.format, type, params);
    const headers = { 'Content-Type': 'application/json', 'User-Agent': 'tracker-porti-webhook/1.0' };
    if (webhook.secret) {
      headers['X-Tracker-Signature'] = 'sha256=' + crypto.createHmac('sha256', webhook.secret).update(body).digest('hex');
    }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(
      u,
      { method: 'POST', headers, timeout: POST_TIMEOUT_MS, lookup: guardedLookup },
      (res) => {
        res.resume(); // drain
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        if (!ok) appLog.warn('WEBHOOK', appLog.t('webhook.bad_status', { url: u.host, status: res.statusCode }));
        resolve(ok);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => {
      appLog.warn('WEBHOOK', appLog.t('webhook.failed', { url: u.host, error: e.message }));
      resolve(false);
    });
    req.end(body);
  });
}

// Fire a user's webhooks subscribed to `type` (fire-and-forget). group_* types
// carry an extra per-category master gate (GROUP_PREF_KEY) checked here, before
// the per-webhook `events` filter — the 7 pre-existing types have no such gate.
function dispatch(userId, type, params) {
  const prefKey = GROUP_PREF_KEY[type];
  if (prefKey && !userPrefs.get(userId)[prefKey]) return;
  let hooks;
  try {
    hooks = load(userId);
  } catch {
    return;
  }
  for (const w of hooks) {
    if (w.enabled && w.events.includes(type)) post(w, type, params); // no await
  }
}

// Broadcast a global event (e.g. AIS outage) to every user that has webhooks.
function broadcast(type, params) {
  for (const uid of db.getUserIdsWithSetting(SETTING_KEY)) dispatch(uid, type, params);
}

// Send a synthetic test event to one webhook (awaited; drives the UI button).
async function sendTest(userId, id) {
  const w = load(userId).find((x) => x.id === id);
  if (!w) return false;
  return post(w, 'high_risk', { name: 'TEST VESSEL', mmsi: 0, area: 'test', score: 99, band: 'high', test: true });
}

module.exports = { EVENT_TYPES, FORMATS, list, add, update, remove, dispatch, broadcast, sendTest, validateUrl };
