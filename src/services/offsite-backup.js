'use strict';

// External copy of the backups on an S3-compatible storage (Backblaze B2, Cloudflare
// R2…). OFF until BACKUP_S3_* are all configured.
//
// Why: on hosts with an ephemeral disk (DigitalOcean App Platform) database and
// data/backups vanish together at every container replacement, so the on-disk
// auto-restore has nothing to work with. With this on:
//   - every backup is also uploaded, and one more at shutdown;
//   - at boot with no local data the newest one that holds any is brought back
//     (routes/export.js restoreAtBoot) before the app starts listening.
//
// Safety rules, all born from "an empty database must never replace a good copy":
//   - objects are versions named by timestamp and never overwritten;
//   - rotation keeps recent, daily and the last full-size copy (see lib/retention),
//     under a ceiling in bytes that also counts the hidden versions B2 leaves behind
//     (deleting without a version id only hides a file there, and it still bills);
//   - if this run started empty although the storage held data, uploads stay blocked
//     until an administrator restores or saves a backup by hand.
//
// S3 protocol by hand (SigV4 on node:crypto): four calls don't justify an SDK. Files
// are compressed, hashed and sent as streams, never loaded in the heap.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const appLog = require('./app-log');
const lifecycle = require('../lib/lifecycle');
const { selectToKeep } = require('../lib/retention');
const { BACKUP_S3 } = require('../config');

const TIMEOUT_MS = 60 * 1000; // socket inactivity
const KEEP = { newest: 8, days: 14 };
const NAME_RE = /^tracker-porti-(auto|manual)backup-[\w-]+\.tpbk\.gz$/;

const isEnabled = () => !!(BACKUP_S3.endpoint && BACKUP_S3.bucket && BACKUP_S3.key && BACKUP_S3.secret);

const status = { lastUploadAt: null, lastFile: null, lastError: null, failures: 0, blocked: null, usedBytes: 0 };

// ── S3 requests ──────────────────────────────────────────────────────────────
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function request(method, key, { query = {}, file = null, fileHash = null, saveTo = null } = {}) {
  const base = new URL(BACKUP_S3.endpoint);
  const uri = `/${enc(BACKUP_S3.bucket)}${key ? '/' + key.split('/').map(enc).join('/') : ''}`;
  const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payload = file ? fileHash : sha256('');
  const headers = { host: base.host, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate };
  const signed = Object.keys(headers).sort();
  const canonical = [method, uri, qs, ...signed.map((h) => `${h}:${headers[h]}`), '', signed.join(';'), payload].join('\n');
  const scope = `${day}/${BACKUP_S3.region}/s3/aws4_request`;
  const signingKey = [BACKUP_S3.region, 's3', 'aws4_request'].reduce(hmac, hmac('AWS4' + BACKUP_S3.secret, day));
  const signature = crypto.createHmac('sha256', signingKey).update(['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')).digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${BACKUP_S3.key}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${signature}`;
  headers['content-length'] = file ? fs.statSync(file).size : 0;

  return new Promise((resolve, reject) => {
    const lib = base.protocol === 'http:' ? http : https;
    const req = lib.request(
      { hostname: base.hostname, port: base.port || undefined, method, path: uri + (qs ? `?${qs}` : ''), headers, timeout: TIMEOUT_MS },
      (res) => {
        res.on('error', reject);
        if (saveTo && res.statusCode === 200) {
          const out = fs.createWriteStream(saveTo);
          out.on('error', (e) => { res.destroy(); reject(e); });
          out.on('finish', () => {
            const expected = Number(res.headers['content-length']);
            if (expected && fs.statSync(saveTo).size !== expected) reject(new Error('download incompleto'));
            else resolve('');
          });
          res.pipe(out);
          return;
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { if (text.length < 5e6) text += c; });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) return resolve(text);
          reject(new Error(`HTTP ${res.statusCode}${(text.match(/<Code>([^<]+)/) || [])[1] ? ' ' + text.match(/<Code>([^<]+)/)[1] : ''}`));
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (file) {
      const src = fs.createReadStream(file);
      src.on('error', (e) => req.destroy(e));
      src.pipe(req);
    } else req.end();
  });
}

const tag = (xml, t) => (xml.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];

async function* pages(query, nextOf) {
  let extra = {};
  for (;;) {
    const xml = await request('GET', '', { query: { ...query, prefix: BACKUP_S3.prefix, ...extra } });
    if (!/<List(Bucket|Versions)Result/.test(xml)) throw new Error('risposta non riconosciuta');
    yield xml;
    if (tag(xml, 'IsTruncated') !== 'true') return;
    extra = nextOf(xml);
  }
}

let versioned = true; // until the storage says it doesn't list versions (R2)

/** Everything under our prefix, hidden versions included, newest first:
 *  [{ filename, key, versionId, live, size, mtime }]. */
async function inventory() {
  const parse = (x, live) => ({
    key: tag(x, 'Key') || '', filename: (tag(x, 'Key') || '').slice(BACKUP_S3.prefix.length),
    versionId: tag(x, 'VersionId') || null, live, size: Number(tag(x, 'Size')) || 0, mtime: Date.parse(tag(x, 'LastModified')),
  });
  const out = [];
  if (versioned) {
    try {
      const next = (x) => ({ 'key-marker': tag(x, 'NextKeyMarker') || '', 'version-id-marker': tag(x, 'NextVersionIdMarker') || '' });
      for await (const xml of pages({ versions: '' }, next)) {
        for (const [, x] of xml.matchAll(/<Version>([\s\S]*?)<\/Version>/g)) out.push(parse(x, tag(x, 'IsLatest') === 'true'));
        for (const [, x] of xml.matchAll(/<DeleteMarker>([\s\S]*?)<\/DeleteMarker>/g)) out.push(parse(x, false));
      }
      return out.sort((a, b) => b.mtime - a.mtime);
    } catch (e) {
      if (!/HTTP 501|NotImplemented/.test(e.message)) throw e;
      versioned = false;
    }
  }
  const next = (x) => ({ 'continuation-token': tag(x, 'NextContinuationToken') || '' });
  for await (const xml of pages({ 'list-type': '2' }, next)) {
    for (const [, x] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) out.push(parse(x, true));
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

const isBackup = (f) => f.live && NAME_RE.test(f.filename);

/** Backups that can be restored, newest first. */
const list = async () => (await inventory()).filter(isBackup);

/** Bring one backup to `dir`, unpacked and with its date. Returns its local name. */
async function download({ key, filename, mtime }, dir) {
  const name = filename.replace(/\.gz$/, '');
  const dest = path.join(dir, name);
  const gz = `${dest}.gz.partial`;
  try {
    await request('GET', key, { saveTo: gz });
    await pipeline(fs.createReadStream(gz), zlib.createGunzip(), fs.createWriteStream(`${dest}.partial`));
    fs.renameSync(`${dest}.partial`, dest);
    fs.utimesSync(dest, new Date(mtime), new Date(mtime));
  } finally {
    for (const f of [gz, `${dest}.partial`]) fs.rmSync(f, { force: true });
  }
  return name;
}

/** Delete what rotation doesn't keep, making room for `incoming` ({ filename, size })
 *  under the ceiling. Throws WITHOUT deleting anything when it can't fit: an oversized
 *  backup must not cost the ones already there. */
async function makeRoom(incoming) {
  const all = await inventory();
  const next = { ...incoming, mtime: Date.now() };
  const keep = selectToKeep([next, ...all.filter(isBackup)], { ...KEEP, maxBytes: BACKUP_S3.maxBytes });
  // Hidden versions and delete markers of our own files go too; anything else under
  // the prefix is left alone, but counted.
  const drop = all.filter((f) => NAME_RE.test(f.filename) && !keep.has(f));
  const gone = new Set(drop);
  const used = all.reduce((n, f) => (gone.has(f) ? n : n + f.size), incoming.size);
  if (used > BACKUP_S3.maxBytes) {
    throw new Error(`spazio esaurito: servirebbero ${Math.round(used / 1e6)} MB su ${Math.round(BACKUP_S3.maxBytes / 1e6)}`);
  }
  for (const f of drop) await request('DELETE', f.key, { query: f.versionId ? { versionId: f.versionId } : {} });
  status.usedBytes = used;
}

// ── Upload queue ─────────────────────────────────────────────────────────────
// One at a time, always the newest: a backup waiting behind a slow upload is
// superseded by the next one.
let current = null; // running upload promise
let waiting = null; // path queued behind it

function upload(file) {
  if (!isEnabled()) return Promise.resolve();
  if (status.blocked && !path.basename(file).startsWith('tracker-porti-manual')) {
    lifecycle.record('offsite_blocked', { reason: status.blocked });
    return Promise.resolve();
  }
  status.blocked = null;
  if (current) { waiting = file; return current; }
  current = run(file).finally(() => {
    current = null;
    if (waiting) { const next = waiting; waiting = null; return upload(next); }
  });
  return current;
}

async function run(file) {
  const filename = `${path.basename(file)}.gz`;
  const gz = `${file}.gz.partial`; // same suffix the boot cleanup looks for
  try {
    await pipeline(fs.createReadStream(file), zlib.createGzip({ level: 1 }), fs.createWriteStream(gz));
    const hash = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(gz), hash);
    const size = fs.statSync(gz).size;
    await makeRoom({ filename, size });
    await request('PUT', BACKUP_S3.prefix + filename, { file: gz, fileHash: hash.digest('hex') });
    Object.assign(status, { lastUploadAt: new Date().toISOString(), lastFile: filename, lastError: null, failures: 0 });
    lifecycle.record('offsite_upload', { file: filename, size, usedMB: Math.round(status.usedBytes / 1e6) });
  } catch (e) {
    status.lastError = e.message;
    status.failures++;
    lifecycle.record('offsite_upload_failed', { file: filename, error: e.message, failures: status.failures });
    appLog.error('BACKUP', `Copia esterna del backup non riuscita: ${e.message}`);
    if (status.failures === 3) alertAdmin(`La copia esterna dei backup non riesce da 3 tentativi: ${e.message}`);
  } finally {
    fs.rmSync(gz, { force: true });
  }
}

/** Resolves when nothing is being uploaded any more, or after `ms`. */
function settle(ms) {
  const idle = async () => { while (current) await current; };
  return Promise.race([idle(), new Promise((r) => setTimeout(r, ms))]);
}

function block(reason) { status.blocked = reason; }
function unblock() { status.blocked = null; }

function alertAdmin(text) {
  return require('./telegram').sendAdminAlert(text); // lazy: avoids a load-time cycle
}

const getStatus = () => ({ enabled: isEnabled(), ...status });

module.exports = { isEnabled, list, download, upload, settle, block, unblock, alertAdmin, getStatus };
