import { el } from './dom.js';
import { S, PAGE_SIZE, saveShipFilters } from './store.js';
import { api } from './api.js';
import { showAlert } from './toast.js';
import { renderActiveMap, renderSfPositions, renderMstPositions, seekTrackTo } from './maps.js';
import { showView } from './views.js';
import { t, getLang } from './i18n.js';
import { exportShips, exportTrack, exportBerths } from './geoexport.js';
import { loadGroupState, getGroupState, displayName } from './group.js';
import {
  escHtml,
  formatTime,
  formatLatLon,
  formatAgo,
  formatDuration,
  shortType,
  navStatus,
  directionBadge,
  directionLabel,
  shipTypeLabel,
  shipTypeBadge,
  riskBadge,
  riskClass,
  cargoTypeHtml,
  loadStateHtml,
  infoIcon,
} from './helpers.js';

// ── Detail header buttons ────────────────────────────────────────────────────
export function updateDetailFlagBtn(flagged) {
  el.btnFlagDetail.dataset.flagged = flagged ? '1' : '0';
  el.btnFlagDetail.classList.toggle('flagged', !!flagged);
  el.btnFlagDetail.textContent = flagged ? '★' : '☆';
  el.btnFlagDetail.title = flagged ? t('detail.flagRemove') : t('detail.flagAdd');
}

export function updateDetailSeenBtn(seen) {
  el.btnSeenDetail.dataset.seen = seen ? '1' : '0';
  el.btnSeenDetail.classList.toggle('seen', !!seen);
  el.btnSeenDetail.title = seen ? t('detail.seenRemove') : t('detail.seenAdd');
}

export function updateDetailFollowBtn(followed) {
  if (!el.btnFollowDetail) return;
  el.btnFollowDetail.dataset.followed = followed ? '1' : '0';
  el.btnFollowDetail.classList.toggle('followed', !!followed);
  el.btnFollowDetail.title = followed ? t('detail.followRemove') : t('detail.followAdd');
}

export function updateDetailFollowStatus(shipData) {
  const badge = document.getElementById('follow-status-detail');
  if (!badge) return;
  const searching = shipData.followed && shipData.search_mode;
  badge.classList.toggle('hidden', !searching);
  if (searching) {
    const months = Math.round(S.followStaleHours / 24 / 30);
    badge.dataset.tip = t('follow.staleTip', { months });
  }
  // Dedicated, separate ShipFinder indicator: shown alongside "in ricerca" when we
  // have a scraped last-known position — distinguishes "located on ShipFinder" from
  // a live AIS re-acquisition (the ship is still AIS-dark).
  const sfBadge = document.getElementById('sf-status-detail');
  if (sfBadge) {
    const hasSf = !!(shipData.followed && shipData.sf_last_at);
    sfBadge.classList.toggle('hidden', !hasSf);
    if (hasSf) sfBadge.textContent = `📍 ${t('follow.sfSeen', { time: formatTime(shipData.sf_last_at) })}`;
  }
  const mstBadge = document.getElementById('mst-status-detail');
  if (mstBadge) {
    const hasMst = !!(shipData.followed && shipData.mst_last_at);
    mstBadge.classList.toggle('hidden', !hasMst);
    if (hasMst) mstBadge.textContent = `📍 ${t('follow.mstSeen', { time: formatTime(shipData.mst_last_at) })}`;
  }
}

export function updateDetailMilitaryBtn(isMilitary) {
  el.btnMilitaryDetail.dataset.military = isMilitary ? '1' : '0';
  el.btnMilitaryDetail.classList.toggle('active', !!isMilitary);
  const label = isMilitary ? t('detail.militaryActive') : t('detail.militaryAdd');
  el.btnMilitaryDetail.title = isMilitary ? t('detail.militaryRemove') : t('detail.militaryAdd');
  document.getElementById('military-btn-label').textContent = label;
}

export function updateDetailNotifMuteBtn(muted) {
  el.btnNotifMuteDetail.dataset.muted = muted ? '1' : '0';
  el.btnNotifMuteDetail.classList.toggle('muted', !!muted);
  el.btnNotifMuteDetail.textContent = muted ? '🔕' : '🔔';
  el.btnNotifMuteDetail.title = muted ? t('detail.notifMuteRemove') : t('detail.notifMuteAdd');
}

// ── "Taken in charge" (group triage) ────────────────────────────────────────
// Whole cluster (tags + self-take button + assign dropdown) only makes sense
// for a user bound to a group — hidden entirely otherwise (see CLAUDE.md
// "Gruppi utenti").
function chargeUserLabel(userId) {
  const grp = getGroupState();
  return userId === grp.youId ? t('groupActivity.you') : displayName(grp.membersById.get(userId));
}

function renderDetailChargeTags(chargedBy) {
  if (!el.chargeTagsDetail) return;
  el.chargeTagsDetail.innerHTML = (chargedBy || [])
    .map(
      (c) => `
      <span class="charge-tag">${escHtml(chargeUserLabel(c.userId))}
        <button type="button" class="charge-tag-remove" data-uid="${c.userId}" title="${escHtml(t('detail.chargeRemoveOther'))}">✕</button>
      </span>`
    )
    .join('');
}

function renderDetailChargeAssignMenu(chargedBy) {
  if (!el.chargeAssignMenuDetail) return;
  const grp = getGroupState();
  const chargedIds = new Set((chargedBy || []).map((c) => c.userId));
  const others = grp.members.filter((m) => m.id !== grp.youId);
  if (!others.length) {
    el.chargeAssignMenuDetail.innerHTML = `<div class="charge-assign-empty">${escHtml(t('detail.chargeAssignEmpty'))}</div>`;
    return;
  }
  el.chargeAssignMenuDetail.innerHTML = others
    .map((m) => {
      const active = chargedIds.has(m.id);
      return `<button type="button" data-uid="${m.id}" class="${active ? 'charge-assign-active' : ''}">${active ? '✓ ' : ''}${escHtml(displayName(m))}</button>`;
    })
    .join('');
}

export function updateDetailChargeControls(shipData) {
  if (!el.chargeControlsDetail) return;
  const grp = getGroupState();
  el.chargeControlsDetail.classList.toggle('hidden', !grp.inGroup);
  if (!grp.inGroup) return;
  const chargedBy = shipData?.chargedBy || [];
  const chargedByMe = chargedBy.some((c) => c.userId === grp.youId);
  el.btnChargeDetail.dataset.charged = chargedByMe ? '1' : '0';
  el.btnChargeDetail.classList.toggle('charged-by-me', chargedByMe);
  el.btnChargeDetail.title = chargedByMe ? t('detail.chargeRemove') : t('detail.chargeAdd');
  renderDetailChargeTags(chargedBy);
  renderDetailChargeAssignMenu(chargedBy);
}

// Wrap a detail-action click handler: ignore re-entrant clicks, disable the
// button while the PATCH is in flight (no double-submit), and surface an error
// toast instead of leaving an unhandled rejection when the request fails.
function guardDetailBtn(btn, fn) {
  btn.addEventListener('click', async () => {
    if (btn.disabled || S.detailMmsi == null) return;
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      showAlert(t('error.action'), escHtml(e.message || String(e)));
    } finally {
      btn.disabled = false;
    }
  });
}

guardDetailBtn(el.btnNotifMuteDetail, async () => {
  const newMuted = el.btnNotifMuteDetail.dataset.muted === '1' ? 0 : 1;
  await api(`/api/ships/${S.detailMmsi}/notif-muted`, 'PATCH', { notif_muted: newMuted });
  updateDetailNotifMuteBtn(newMuted);
  if (S.detailShipData) S.detailShipData.notif_muted = newMuted;
});

if (el.btnChargeDetail) {
  guardDetailBtn(el.btnChargeDetail, async () => {
    const newCharged = el.btnChargeDetail.dataset.charged === '1' ? 0 : 1;
    const res = await api(`/api/ships/${S.detailMmsi}/charge`, 'PATCH', { on: !!newCharged });
    if (S.detailShipData) S.detailShipData.chargedBy = res.chargedBy || [];
    updateDetailChargeControls(S.detailShipData);
  });
}

// Assign-to-member dropdown: toggle open/closed, apply on click, close on any
// outside click. Any group member may assign/unassign any co-member (same
// open model as flag/follow/mute/seen) — routes/ships.js only checks that the
// target actually belongs to the group.
if (el.btnChargeAssignDetail) {
  el.btnChargeAssignDetail.addEventListener('click', (e) => {
    e.stopPropagation();
    el.chargeAssignMenuDetail.classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (el.chargeAssignDetail && !el.chargeAssignDetail.contains(e.target)) {
      el.chargeAssignMenuDetail.classList.add('hidden');
    }
  });
  el.chargeAssignMenuDetail.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-uid]');
    if (!btn || S.detailMmsi == null) return;
    const targetUserId = Number(btn.dataset.uid);
    const alreadyCharged = btn.classList.contains('charge-assign-active');
    el.chargeAssignMenuDetail.classList.add('hidden');
    try {
      const res = await api(`/api/ships/${S.detailMmsi}/charge`, 'PATCH', { on: !alreadyCharged, targetUserId });
      if (S.detailShipData) S.detailShipData.chargedBy = res.chargedBy || [];
      updateDetailChargeControls(S.detailShipData);
    } catch (err) {
      showAlert(t('error.action'), escHtml(err.message || String(err)));
    }
  });
}

if (el.chargeTagsDetail) {
  el.chargeTagsDetail.addEventListener('click', async (e) => {
    const btn = e.target.closest('.charge-tag-remove');
    if (!btn || S.detailMmsi == null) return;
    const targetUserId = Number(btn.dataset.uid);
    try {
      const res = await api(`/api/ships/${S.detailMmsi}/charge`, 'PATCH', { on: false, targetUserId });
      if (S.detailShipData) S.detailShipData.chargedBy = res.chargedBy || [];
      updateDetailChargeControls(S.detailShipData);
    } catch (err) {
      showAlert(t('error.action'), escHtml(err.message || String(err)));
    }
  });
}

guardDetailBtn(el.btnFlagDetail, async () => {
  const newFlag = el.btnFlagDetail.dataset.flagged === '1' ? 0 : 1;
  await api(`/api/ships/${S.detailMmsi}/flag`, 'PATCH', { flagged: newFlag });
  updateDetailFlagBtn(newFlag);
  if (S.detailShipData) S.detailShipData.flagged = newFlag;
});

guardDetailBtn(el.btnSeenDetail, async () => {
  const newSeen = el.btnSeenDetail.dataset.seen === '1' ? 0 : 1;
  await api(`/api/ships/${S.detailMmsi}/seen`, 'PATCH', { seen: newSeen });
  updateDetailSeenBtn(newSeen);
  if (S.detailShipData) S.detailShipData.seen = newSeen;
});

if (el.btnFollowDetail) {
  guardDetailBtn(el.btnFollowDetail, async () => {
    const newFollow = el.btnFollowDetail.dataset.followed === '1' ? 0 : 1;
    const res = await api(`/api/ships/${S.detailMmsi}/follow`, 'PATCH', { followed: newFollow });
    updateDetailFollowBtn(newFollow);
    if (S.detailShipData) {
      S.detailShipData.followed = newFollow;
      if (!newFollow) S.detailShipData.search_mode = 0;
    }
    updateDetailFollowStatus(S.detailShipData || { followed: newFollow, search_mode: 0 });
    // Re-follow of a ship with a stale position runs a background worldwide
    // re-acquisition (up to ~90s). Tell the user it's underway and may revert.
    if (newFollow && res && res.reacquiring) {
      showAlert(t('search.reacquiring'), t('search.reacquiringHint'));
    }
  });
}

guardDetailBtn(el.btnMilitaryDetail, async () => {
  const newMilitary = el.btnMilitaryDetail.dataset.military === '1' ? 0 : 1;
  await api(`/api/ships/${S.detailMmsi}/military`, 'PATCH', { is_military: newMilitary });
  updateDetailMilitaryBtn(newMilitary);
  if (S.detailShipData) S.detailShipData.is_military = newMilitary;
});

if (el.btnReportDetail) {
  el.btnReportDetail.addEventListener('click', () => {
    if (S.detailMmsi != null) generateReport(S.detailMmsi);
  });
}

// Track export (GeoJSON/KML): fetch the full track and emit a LineString + per-fix points.
const trackGeo = (fmt) => async () => {
  if (S.detailMmsi == null) return;
  try {
    const r = await api(`/api/ships/${S.detailMmsi}/track`);
    const name = S.detailShipData?.ship_name || el.detailName?.textContent || '';
    if (!exportTrack(r.points || [], { mmsi: S.detailMmsi, name }, fmt)) showAlert(t('export.emptyTrack'));
  } catch {
    showAlert(t('export.emptyTrack'));
  }
};
const trackExpSel = document.getElementById('track-export-sel');
if (trackExpSel) trackExpSel.addEventListener('change', async (e) => {
  const fmt = e.target.value;
  if (!fmt) return;
  e.target.value = '';
  await trackGeo(fmt)();
});

el.btnSaveNotes.addEventListener('click', async () => {
  if (S.detailMmsi == null) return;
  try {
    await api(`/api/ships/${S.detailMmsi}/notes`, 'PATCH', { notes: el.detailNotesEl.value });
    el.btnSaveNotes.textContent = t('detail.notesSaved');
    setTimeout(() => {
      el.btnSaveNotes.textContent = t('detail.notesSave');
    }, 2000);
  } catch {
    /* ignore */
  }
});

// ── Active table sort ─────────────────────────────────────────────────────────
let activeShipsData = [];
let activeSort = { col: null, dir: 'asc' };
let pastShipsData = [];
let pastSort = { col: null, dir: 'asc' };

export function sortShips(ships, col, dir) {
  if (!col) return ships;
  return [...ships].sort((a, b) => {
    let va, vb;
    if (col === 'risk') {
      va = a.risk?.score ?? -1;
      vb = b.risk?.score ?? -1;
      return dir === 'asc' ? va - vb : vb - va;
    }
    if (col === 'duration_ms') {
      va = a.last_seen_at && a.first_seen_at ? new Date(a.last_seen_at) - new Date(a.first_seen_at) : -1;
      vb = b.last_seen_at && b.first_seen_at ? new Date(b.last_seen_at) - new Date(b.first_seen_at) : -1;
      return dir === 'asc' ? va - vb : vb - va;
    }
    if (col === 'last_sog' || col === 'mmsi') {
      va = a[col] ?? -1;
      vb = b[col] ?? -1;
      return dir === 'asc' ? va - vb : vb - va;
    }
    if (col === 'ship_type') {
      va = shipTypeLabel(a.ship_type);
      vb = shipTypeLabel(b.ship_type);
      const cmp = va.localeCompare(vb);
      return dir === 'asc' ? cmp : -cmp;
    }
    if (col === 'direction') {
      va = directionLabel(a.direction);
      vb = directionLabel(b.direction);
      const cmp = va.localeCompare(vb);
      return dir === 'asc' ? cmp : -cmp;
    }
    va = (a[col] ?? '').toString();
    vb = (b[col] ?? '').toString();
    const cmp = va.localeCompare(vb);
    return dir === 'asc' ? cmp : -cmp;
  });
}

// ── List filters (client-side) ─────────────────────────────────────────────────
export function filterShips(ships, f, opts = {}) {
  const q = (f.q || '').trim().toLowerCase();
  const grp = getGroupState();
  return ships.filter((s) => {
    if (f.band && s.risk?.band !== f.band) return false;
    if (f.flagged && !s.flagged) return false;
    // Ships marked as seen are hidden unless the "viste" toggle is on; flagged
    // ships are always kept (segnalate hanno priorità). Only filters that opt in
    // (active/past, which carry a showSeen field) apply this — the followed lists
    // have no such field and keep showing seen ships.
    if ('showSeen' in f && !f.showSeen && s.seen && !s.flagged) return false;
    if (opts.inPort && f.inPort && !s.in_port) return false;
    if (f.charge) {
      const chargedBy = s.chargedBy || [];
      if (f.charge === 'me') {
        if (!chargedBy.some((c) => c.userId === grp.youId)) return false;
      } else if (f.charge === 'none') {
        if (chargedBy.length) return false;
      } else if (!chargedBy.some((c) => c.userId === Number(f.charge))) {
        return false;
      }
    }
    if (q) {
      const chargeNames = (s.chargedBy || []).map((c) => displayName(grp.membersById.get(c.userId))).join(' ');
      const hay = [s.ship_name, s.mmsi, s.imo_number, s.destination, s.call_sign, chargeNames]
        .map((v) => (v == null ? '' : String(v).toLowerCase()))
        .join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function updateFilterCount(elId, shown, total) {
  const node = document.getElementById(elId);
  if (!node) return;
  node.textContent = shown === total ? '' : t('filter.count', { shown, total });
}

// How many ships the "viste" toggle is currently hiding: the marginal difference
// between what would show with seen ships included and what shows now (so other
// active filters are accounted for). Zero when the toggle is on.
export function countHiddenSeen(ships, f, opts = {}) {
  if (f.showSeen) return 0;
  const withSeen = filterShips(ships, { ...f, showSeen: true }, opts);
  const without = filterShips(ships, f, opts);
  return withSeen.length - without.length;
}

export function updateSeenHidden(elId, count) {
  const node = document.getElementById(elId);
  if (!node) return;
  if (count > 0) {
    node.innerHTML = escHtml(t('filter.seenHidden', { n: count })) + infoIcon(t('filter.showSeen'), t('filter.seenHiddenInfo'));
  } else {
    node.innerHTML = '';
  }
}

// ── CSV export (client-side, current filtered + sorted view) ───────────────────
function downloadCsv(filename, headers, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  // BOM so Excel detects UTF-8.
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function exportShipsCsv(ships, prefix) {
  const headers = [
    t('export.csv.mmsi'), t('export.csv.name'), t('export.csv.type'), t('export.csv.dest'),
    t('export.csv.sog'), t('export.csv.cog'), t('export.csv.inPort'), t('export.csv.risk'),
    t('export.csv.band'), t('export.csv.flagged'), t('export.csv.military'),
    t('export.csv.firstSeen'), t('export.csv.lastSeen'), t('export.csv.callSign'),
    t('export.csv.imo'), t('export.csv.lat'), t('export.csv.lon'),
  ];
  const yes = t('export.csv.yes');
  const no = t('export.csv.no');
  const rows = ships.map((s) => [
    s.mmsi, s.ship_name, s.ship_type, s.destination, s.last_sog, s.last_cog,
    s.in_port ? yes : no, s.risk?.score, s.risk?.band, s.flagged ? yes : no,
    s.is_military ? yes : no, s.first_seen_at, s.last_seen_at, s.call_sign,
    s.imo_number, s.last_latitude, s.last_longitude,
  ]);
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  downloadCsv(`${prefix}-${ts}.csv`, headers, rows);
}

function applyActiveSortHeader() {
  const thead = el.activeBody.closest('table').tHead;
  for (const th of thead.querySelectorAll('th[data-col]')) {
    const asc = th.dataset.col === activeSort.col && activeSort.dir === 'asc';
    const desc = th.dataset.col === activeSort.col && activeSort.dir === 'desc';
    th.classList.toggle('sort-asc', asc);
    th.classList.toggle('sort-desc', desc);
    th.setAttribute('aria-sort', asc ? 'ascending' : desc ? 'descending' : 'none');
  }
}

function applyPastSortHeader() {
  const thead = el.pastBody.closest('table').tHead;
  for (const th of thead.querySelectorAll('th[data-col]')) {
    const asc = th.dataset.col === pastSort.col && pastSort.dir === 'asc';
    const desc = th.dataset.col === pastSort.col && pastSort.dir === 'desc';
    th.classList.toggle('sort-asc', asc);
    th.classList.toggle('sort-desc', desc);
    th.setAttribute('aria-sort', asc ? 'ascending' : desc ? 'descending' : 'none');
  }
}

// ── Active ships ─────────────────────────────────────────────────────────────
export async function loadActive() {
  try {
    const qs = new URLSearchParams();
    if (S.currentPreset) qs.set('area', S.currentPreset);
    if (S.showActiveTrails) qs.set('trails', '1');
    const [data, alertsData] = await Promise.all([
      api(`/api/ships/active${qs.toString() ? `?${qs}` : ''}`),
      api('/api/alerts').catch(() => null),
    ]);
    if (alertsData?.alerts?.length) {
      for (const a of alertsData.alerts) {
        const name = a.ship_name || `MMSI ${a.mmsi}`;
        showAlert(
          t('alert.flagged'),
          `<strong>${escHtml(name)}</strong><br>${shipTypeLabel(a.ship_type)}`,
          10000
        );
      }
    }
    const ships = data.ships || [];
    el.activeCount.textContent = ships.length;
    renderActiveTable(ships);
  } catch {
    /* ignore */
  }
}

// Row-level "taken in charge" fragment: a self-take toggle button (only for a
// user bound to a group) + the tag list of whoever already has it. Assigning to
// a SPECIFIC co-member needs more room than a table cell offers, so that only
// lives in the detail header (see updateDetailChargeControls) — the row only
// offers "take/release for myself" plus removing anyone's tag.
function chargeCellHtml(s) {
  const grp = getGroupState();
  if (!grp.inGroup) return '';
  const chargedBy = s.chargedBy || [];
  const chargedByMe = chargedBy.some((c) => c.userId === grp.youId);
  const btn = `
    <button class="charge-btn ${chargedByMe ? 'charged-by-me' : ''}"
            data-mmsi="${s.mmsi}" data-charged="${chargedByMe ? 1 : 0}"
            title="${chargedByMe ? t('detail.chargeRemove') : t('detail.chargeAdd')}">
      🧑‍✈️
    </button>`;
  if (!chargedBy.length) return btn;
  const tags = chargedBy
    .map(
      (c) => `
      <span class="charge-tag">${escHtml(chargeUserLabel(c.userId))}
        <button type="button" class="charge-tag-remove" data-mmsi="${s.mmsi}" data-uid="${c.userId}" title="${escHtml(t('detail.chargeRemoveOther'))}">✕</button>
      </span>`
    )
    .join('');
  return `${btn}<span class="charge-tags">${tags}</span>`;
}

export function flagSeenButtonsHtml(s) {
  return `
    <button class="flag-btn ${s.flagged ? 'flagged' : ''}"
            data-mmsi="${s.mmsi}" data-flagged="${s.flagged}"
            title="${s.flagged ? t('detail.flagRemove') : t('detail.flagAdd')}">
      ${s.flagged ? '★' : '☆'}
    </button>
    <button class="seen-btn ${s.seen ? 'seen' : ''}"
            data-mmsi="${s.mmsi}" data-seen="${s.seen}"
            title="${s.seen ? t('detail.seenRemove') : t('detail.seenAdd')}">
      ✓
    </button>
    <button class="follow-btn ${s.followed ? 'followed' : ''}"
            data-mmsi="${s.mmsi}" data-followed="${s.followed ? 1 : 0}"
            title="${s.followed ? t('detail.followRemove') : t('detail.followAdd')}">
      🗺
    </button>
    ${chargeCellHtml(s)}`;
}

// Bare `await api(...)` with no try/catch used to mean a rejected request (403
// tester over quota, 404 outside area, ...) failed completely silently: the
// promise rejected, reload() never ran, and nothing told the user their click
// did nothing. Every handler below now reports the failure the same way
// guardDetailBtn does for the detail-header buttons.
function reportRowActionError(e) {
  showAlert(t('error.action'), escHtml(e.message || String(e)));
}
export function bindFlagSeenButtons(tbody, reload) {
  tbody.querySelectorAll('.flag-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mmsi = Number(btn.dataset.mmsi);
      const newFlag = Number(btn.dataset.flagged) ? 0 : 1;
      try {
        await api(`/api/ships/${mmsi}/flag`, 'PATCH', { flagged: newFlag });
        reload();
      } catch (err) { reportRowActionError(err); }
    });
  });
  tbody.querySelectorAll('.seen-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mmsi = Number(btn.dataset.mmsi);
      const newSeen = Number(btn.dataset.seen) ? 0 : 1;
      try {
        await api(`/api/ships/${mmsi}/seen`, 'PATCH', { seen: newSeen });
        reload();
      } catch (err) { reportRowActionError(err); }
    });
  });
  tbody.querySelectorAll('.follow-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mmsi = Number(btn.dataset.mmsi);
      const newFollow = Number(btn.dataset.followed) ? 0 : 1;
      try {
        await api(`/api/ships/${mmsi}/follow`, 'PATCH', { followed: newFollow });
        reload();
      } catch (err) { reportRowActionError(err); }
    });
  });
  tbody.querySelectorAll('.charge-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mmsi = Number(btn.dataset.mmsi);
      const newCharged = Number(btn.dataset.charged) ? 0 : 1;
      try {
        await api(`/api/ships/${mmsi}/charge`, 'PATCH', { on: !!newCharged });
        reload();
      } catch (err) { reportRowActionError(err); }
    });
  });
  tbody.querySelectorAll('.charge-tag-remove').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const mmsi = Number(btn.dataset.mmsi);
      const targetUserId = Number(btn.dataset.uid);
      try {
        await api(`/api/ships/${mmsi}/charge`, 'PATCH', { on: false, targetUserId });
        reload();
      } catch (err) { reportRowActionError(err); }
    });
  });
}

// One compact icon + tooltip instead of stacking the separate "AIS lost" +
// "seen on ShipFinder"/"seen on MyShipTracking" sub-rows followed.js uses:
// area-ship rows already carry flag/seen/charged/military/risk styling, and
// this badge is new on top of all that — a single glyph keeps the row height
// and information density in check instead of compounding the clutter.
function scrapeSourceBadge(s) {
  if (!s.sf_last_at && !s.mst_last_at) return '';
  const useSf = s.sf_last_at && (!s.mst_last_at || new Date(s.sf_last_at) > new Date(s.mst_last_at));
  const at = useSf ? s.sf_last_at : s.mst_last_at;
  const source = useSf ? 'ShipFinder' : 'MyShipTracking';
  const tip = t('active.scrapeSourceTip', { source, time: formatTime(at), ago: formatAgo(s.last_seen_at) });
  return ` <span class="scrape-badge-compact" data-tip="${escHtml(tip)}">🔀</span>`;
}

function renderActiveTable(ships) {
  activeShipsData = ships;
  const filtered = filterShips(ships, S.activeFilter, { inPort: true });
  renderActiveMap(filtered);
  updateFilterCount('active-filter-count', filtered.length, ships.length);
  updateSeenHidden('active-seen-hidden', countHiddenSeen(ships, S.activeFilter, { inPort: true }));
  const sorted = sortShips(filtered, activeSort.col, activeSort.dir);
  if (!sorted.length) {
    el.activeBody.innerHTML =
      `<tr><td colspan="9" class="empty">${ships.length ? t('filter.noMatch') : t('empty.active')}</td></tr>`;
    applyActiveSortHeader();
    return;
  }
  el.activeBody.innerHTML = sorted
    .map(
      (s) => `
    <tr class="ship-row ${s.is_military ? 'military-row' : s.risk?.band === 'high' ? 'risk-row' : ''} ${s.flagged ? 'flagged-row' : ''} ${s.seen ? 'seen-row' : ''} ${s.chargedBy?.length ? 'charged-row' : ''}" data-mmsi="${s.mmsi}" tabindex="0" role="button">
      <td class="col-flags">${flagSeenButtonsHtml(s)}</td>
      <td>${formatTime(s.last_seen_at)}</td>
      <td class="ship-name">${escHtml(s.ship_name) || '—'}${s.in_port ? ` <span class="port-badge">${t('port.badge')}</span>` : ''}${scrapeSourceBadge(s)}</td>
      <td class="mono">${s.mmsi}</td>
      <td>${shipTypeBadge(s.ship_type)}</td>
      <td class="destination">${escHtml(s.destination_label || s.destination) || '—'}</td>
      <td>${s.last_sog != null ? s.last_sog.toFixed(1) + ' kn' : '—'}</td>
      <td>${directionBadge(s.direction)}</td>
      <td class="col-risk">${riskBadge(s.risk)}</td>
    </tr>
  `
    )
    .join('');
  bindShipRows(el.activeBody, 'active', sorted);
  bindFlagSeenButtons(el.activeBody, loadActive);
  applyActiveSortHeader();
}

// Bind sort click handlers once at module load (thead is static HTML).
{
  const thead = document.querySelector('#view-active thead');
  if (thead) {
    for (const th of thead.querySelectorAll('th[data-col]')) {
      th.addEventListener('click', () => {
        if (activeSort.col === th.dataset.col) {
          activeSort.dir = activeSort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          activeSort.col = th.dataset.col;
          activeSort.dir = 'asc';
        }
        renderActiveTable(activeShipsData);
      });
    }
  }
}

{
  const thead = document.querySelector('#view-past thead');
  if (thead) {
    for (const th of thead.querySelectorAll('th[data-col]')) {
      th.addEventListener('click', () => {
        if (pastSort.col === th.dataset.col) {
          pastSort.dir = pastSort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          pastSort.col = th.dataset.col;
          pastSort.dir = 'asc';
        }
        renderPastTable(pastShipsData);
      });
    }
  }
}

// Every sortable header in the app (active/past/followed/GFW tables) shares
// the same static-HTML click-bind pattern above — make them keyboard
// reachable in one pass instead of repeating tabindex/keydown per table.
{
  for (const th of document.querySelectorAll('th[data-col]')) {
    th.tabIndex = 0;
    th.setAttribute('role', 'button');
    th.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      th.click();
    });
  }
}

// ── Filter / export toolbar wiring ─────────────────────────────────────────────
{
  const a = {
    search: document.getElementById('active-search'),
    band: document.getElementById('active-band'),
    charge: document.getElementById('active-charge'),
    inport: document.getElementById('active-inport'),
    flagged: document.getElementById('active-flagged'),
    seen: document.getElementById('active-seen'),
  };
  // Reflect the persisted filter state on the controls before wiring handlers.
  if (a.search) a.search.value = S.activeFilter.q || '';
  if (a.band) a.band.value = S.activeFilter.band || '';
  if (a.inport) a.inport.checked = !!S.activeFilter.inPort;
  if (a.flagged) a.flagged.checked = !!S.activeFilter.flagged;
  if (a.seen) a.seen.checked = !!S.activeFilter.showSeen;
  if (a.search) a.search.addEventListener('input', () => { S.activeFilter.q = a.search.value; saveShipFilters(); renderActiveTable(activeShipsData); });
  if (a.band) a.band.addEventListener('change', () => { S.activeFilter.band = a.band.value; saveShipFilters(); renderActiveTable(activeShipsData); });
  if (a.charge) a.charge.addEventListener('change', () => { S.activeFilter.charge = a.charge.value; saveShipFilters(); renderActiveTable(activeShipsData); });
  if (a.inport) a.inport.addEventListener('change', () => { S.activeFilter.inPort = a.inport.checked; saveShipFilters(); renderActiveTable(activeShipsData); });
  if (a.flagged) a.flagged.addEventListener('change', () => { S.activeFilter.flagged = a.flagged.checked; saveShipFilters(); renderActiveTable(activeShipsData); });
  if (a.seen) a.seen.addEventListener('change', () => { S.activeFilter.showSeen = a.seen.checked; saveShipFilters(); renderActiveTable(activeShipsData); });
  const activeExpSel = document.getElementById('active-export-sel');
  if (activeExpSel) activeExpSel.addEventListener('change', (e) => {
    const fmt = e.target.value;
    if (!fmt) return;
    e.target.value = '';
    const sorted = sortShips(filterShips(activeShipsData, S.activeFilter, { inPort: true }), activeSort.col, activeSort.dir);
    const prefix = t('export.filename.present');
    if (fmt === 'csv') exportShipsCsv(sorted, prefix);
    else if (!exportShips(sorted, fmt, prefix)) showAlert(t('export.empty'));
  });
  const berthsExpSel = document.getElementById('berths-export-sel');
  if (berthsExpSel) berthsExpSel.addEventListener('change', (e) => {
    const fmt = e.target.value;
    if (!fmt) return;
    e.target.value = '';
    if (!exportBerths(S.berthsList, fmt, S.currentPreset || 'area')) showAlert(t('export.emptyBerths'));
  });

  const p = {
    search: document.getElementById('past-search'),
    band: document.getElementById('past-band'),
    charge: document.getElementById('past-charge'),
    flagged: document.getElementById('past-flagged'),
    seen: document.getElementById('past-seen'),
  };
  if (p.search) p.search.value = S.pastFilter.q || '';
  if (p.band) p.band.value = S.pastFilter.band || '';
  if (p.flagged) p.flagged.checked = !!S.pastFilter.flagged;
  if (p.seen) p.seen.checked = !!S.pastFilter.showSeen;
  if (p.search) p.search.addEventListener('input', () => { S.pastFilter.q = p.search.value; saveShipFilters(); renderPastTable(pastShipsData); });
  if (p.band) p.band.addEventListener('change', () => { S.pastFilter.band = p.band.value; saveShipFilters(); renderPastTable(pastShipsData); });
  if (p.charge) p.charge.addEventListener('change', () => { S.pastFilter.charge = p.charge.value; saveShipFilters(); renderPastTable(pastShipsData); });
  if (p.flagged) p.flagged.addEventListener('change', () => { S.pastFilter.flagged = p.flagged.checked; saveShipFilters(); renderPastTable(pastShipsData); });
  if (p.seen) p.seen.addEventListener('change', () => { S.pastFilter.showSeen = p.seen.checked; saveShipFilters(); renderPastTable(pastShipsData); });
  const pastExpSel = document.getElementById('past-export-sel');
  if (pastExpSel) pastExpSel.addEventListener('change', (e) => {
    const fmt = e.target.value;
    if (!fmt) return;
    e.target.value = '';
    const sorted = sortShips(filterShips(pastShipsData, S.pastFilter), pastSort.col, pastSort.dir);
    const prefix = t('export.filename.past');
    if (fmt === 'csv') exportShipsCsv(sorted, prefix);
    else if (!exportShips(sorted, fmt, prefix)) showAlert(t('export.empty'));
  });
}

// Populate/hide one "filtra per chi l'ha presa in carico" <select> from the
// current group roster and reflect the persisted filter value. Hidden entirely
// for a solo user. Shared with followed.js (its own two lists reuse this).
export function populateChargeFilterSelect(selId, filterState) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const grp = getGroupState();
  sel.classList.toggle('hidden', !grp.inGroup);
  if (!grp.inGroup) return;
  const opts = [
    `<option value="">${escHtml(t('filter.chargeAll'))}</option>`,
    `<option value="me">${escHtml(t('filter.chargeMe'))}</option>`,
    `<option value="none">${escHtml(t('filter.chargeNone'))}</option>`,
    ...grp.members.filter((m) => m.id !== grp.youId).map((m) => `<option value="${m.id}">${escHtml(displayName(m))}</option>`),
  ];
  sel.innerHTML = opts.join('');
  sel.value = filterState.charge || '';
}

// Loaded once at app init (see main.js): fetches the group roster; the
// 'group-state-loaded' listener below (fired by group.js once it resolves)
// (re)populates the charge-filter dropdowns and re-renders the currently
// cached lists/detail so tags/rows pick up member names once available.
export function initGroupCharge() {
  loadGroupState();
}

window.addEventListener('group-state-loaded', () => {
  populateChargeFilterSelect('active-charge', S.activeFilter);
  populateChargeFilterSelect('past-charge', S.pastFilter);
  renderActiveTable(activeShipsData);
  renderPastTable(pastShipsData);
  if (S.view === 'detail' && S.detailShipData) updateDetailChargeControls(S.detailShipData);
});

// ── Past ships ───────────────────────────────────────────────────────────────
export async function loadPastCount() {
  try {
    const area = encodeURIComponent(S.currentPreset || '');
    const data = await api(`/api/ships/past/count${area ? `?area=${area}` : ''}`);
    el.pastCount.textContent = data.count ?? 0;
  } catch {
    /* ignore */
  }
}

export async function loadPast() {
  try {
    const area = encodeURIComponent(S.currentPreset || '');
    const data = await api(`/api/ships/past${area ? `?area=${area}` : ''}`);
    const ships = data.ships || [];
    el.pastCount.textContent = ships.length;
    renderPastTable(ships);
  } catch {
    /* ignore */
  }
}

function renderPastTable(ships) {
  pastShipsData = ships;
  const filtered = filterShips(ships, S.pastFilter);
  updateFilterCount('past-filter-count', filtered.length, ships.length);
  updateSeenHidden('past-seen-hidden', countHiddenSeen(ships, S.pastFilter));
  const sorted = sortShips(filtered, pastSort.col, pastSort.dir);
  if (!sorted.length) {
    el.pastBody.innerHTML = `<tr><td colspan="8" class="empty">${ships.length ? t('filter.noMatch') : t('empty.past')}</td></tr>`;
    applyPastSortHeader();
    return;
  }
  el.pastBody.innerHTML = sorted
    .map(
      (s) => `
    <tr class="ship-row ${s.is_military ? 'military-row' : s.risk?.band === 'high' ? 'risk-row' : ''} ${s.flagged ? 'flagged-row' : ''} ${s.seen ? 'seen-row' : ''} ${s.chargedBy?.length ? 'charged-row' : ''}" data-mmsi="${s.mmsi}" data-name="${escHtml(s.ship_name || '')}" tabindex="0" role="button">
      <td class="col-flags">${flagSeenButtonsHtml(s)}</td>
      <td class="ship-name">${escHtml(s.ship_name) || '—'}</td>
      <td class="mono">${s.mmsi}</td>
      <td>${formatTime(s.last_seen_at)}</td>
      <td>${formatTime(s.first_seen_at)}</td>
      <td>${formatDuration(new Date(s.last_seen_at) - new Date(s.first_seen_at))}</td>
      <td>${s.last_sog != null ? s.last_sog.toFixed(1) + ' kn' : '—'}</td>
      <td class="col-risk">${riskBadge(s.risk)}</td>
    </tr>
  `
    )
    .join('');
  bindShipRows(el.pastBody, 'past', sorted);
  bindFlagSeenButtons(el.pastBody, loadPast);
  applyPastSortHeader();
}

export function bindShipRows(tbody, fromView, ships) {
  const isRowControl = (e) =>
    e.target.closest('.flag-btn') || e.target.closest('.seen-btn') || e.target.closest('.follow-btn') || e.target.closest('.charge-btn') || e.target.closest('.charge-tag-remove') || e.target.closest('.risk-badge');
  const openRow = (tr) => {
    S.detailFrom = fromView;
    const mmsi = Number(tr.dataset.mmsi);
    const ship = ships?.find((s) => s.mmsi === mmsi) || null;
    showView('detail', mmsi, ship);
  };
  tbody.querySelectorAll('.ship-row').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (isRowControl(e)) return;
      openRow(tr);
    });
    tr.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (isRowControl(e)) return;
      e.preventDefault();
      openRow(tr);
    });
  });
}

// ── Ship detail ──────────────────────────────────────────────────────────────
export async function loadDetail() {
  if (S.detailMmsi == null) return;
  const mmsi = S.detailMmsi; // pin: the user may open another ship while this loads
  try {
    const [data, shipData, eventsData, historyData, rdvData] = await Promise.all([
      api(`/api/ships/${mmsi}/readings?limit=${PAGE_SIZE}&offset=${S.detailPage * PAGE_SIZE}`),
      api(`/api/ships/${mmsi}`).catch(() => null),
      api(`/api/ships/${mmsi}/events`).catch(() => null),
      api(`/api/ships/${mmsi}/risk-history`).catch(() => null),
      api(`/api/ships/${mmsi}/rendezvous`).catch(() => null),
    ]);
    if (S.detailMmsi !== mmsi) return; // navigated to another ship; drop this response
    renderRiskHistory(historyData?.history || []);
    renderRendezvous(rdvData?.rendezvous || []);
    if (shipData) {
      S.detailShipData = shipData;
      if (shipData.ship_name) el.detailName.textContent = shipData.ship_name;
      updateDetailFlagBtn(shipData.flagged);
      updateDetailSeenBtn(shipData.seen);
      updateDetailFollowBtn(shipData.followed);
      updateDetailFollowStatus(shipData);
      updateDetailMilitaryBtn(shipData.is_military);
      updateDetailNotifMuteBtn(shipData.notif_muted);
      updateDetailChargeControls(shipData);
      if (el.detailNotesEl !== document.activeElement) {
        el.detailNotesEl.value = shipData.notes || '';
      }
      const events = eventsData?.events || [];
      const latestArrival = events.find((e) => e.event_type === 'arrived');
      renderDetailInfoBar(shipData, latestArrival);
      renderSanctionsSection(shipData.risk);
      renderDetailEvents(events);
    }
    S.detailTotal = data.total;
    renderDetailTable(data.rows);
    updateDetailPagination();
  } catch {
    /* ignore */
  }
}

// Source dot + label for the readings table ("is this real AISStream data or
// a ShipFinder/MyShipTracking backup fix?" — see CLAUDE.md "readings.source").
function readingSourceHtml(source) {
  const src = source || 'ais';
  const key = src === 'sf' ? 'source.sf' : src === 'mst' ? 'source.mst' : 'source.ais';
  return `<span class="reading-source"><span class="src-dot src-dot--${src}"></span>${t(key)}</span>`;
}

function renderDetailTable(rows) {
  if (!rows.length) {
    el.detailBody.innerHTML = `<tr><td colspan="10" class="empty">${t('empty.readings')}</td></tr>`;
    return;
  }
  if (!el.detailName.textContent && rows[0].ship_name) {
    el.detailName.textContent = rows[0].ship_name;
  }
  el.detailBody.innerHTML = rows
    .map((r) => {
      const hasPos = r.latitude != null && r.longitude != null;
      return `
    <tr class="reading-row" data-id="${r.id}" data-lat="${hasPos ? r.latitude : ''}" data-lon="${hasPos ? r.longitude : ''}" data-heading="${r.true_heading ?? ''}" data-ts="${escHtml(r.received_at)}">
      <td>${formatTime(r.received_at)}</td>
      <td>${readingSourceHtml(r.source)}</td>
      <td><span class="type-badge ${r.message_type}">${shortType(r.message_type)}</span></td>
      <td>${r.sog != null ? r.sog.toFixed(1) + ' kn' : '—'}</td>
      <td>${r.cog != null ? r.cog.toFixed(1) + '°' : '—'}</td>
      <td>${r.true_heading != null ? r.true_heading + '°' : '—'}</td>
      <td>${r.latitude != null ? r.latitude.toFixed(5) : '—'}</td>
      <td>${r.longitude != null ? r.longitude.toFixed(5) : '—'}</td>
      <td>${navStatus(r.navigational_status)}</td>
      <td class="reading-actions">
        <button type="button" class="reading-action reading-seek" ${hasPos ? '' : 'disabled'}
                data-i18n-title="${hasPos ? 'detail.readingSeekTip' : 'detail.readingNoPos'}"
                title="${hasPos ? t('detail.readingSeekTip') : t('detail.readingNoPos')}">🎯</button>
        <button type="button" class="reading-action reading-json"
                data-i18n-title="detail.readingJsonTip" title="${t('detail.readingJsonTip')}">📄</button>
      </td>
    </tr>
  `;
    })
    .join('');
  el.detailBody.querySelectorAll('.reading-row').forEach((tr) => {
    const { lat, lon, heading, ts } = tr.dataset;
    const hasPos = lat !== '' && lon !== '';
    const seek = () => {
      if (hasPos) seekTrackTo(Number(lat), Number(lon), heading !== '' ? Number(heading) : null, ts);
    };
    tr.addEventListener('click', seek);
    tr.querySelector('.reading-json').addEventListener('click', (e) => {
      e.stopPropagation();
      openReadingModal(Number(tr.dataset.id));
    });
  });
}

function updateDetailPagination() {
  const totalPages = Math.max(1, Math.ceil(S.detailTotal / PAGE_SIZE));
  el.detailPageInfo.textContent = t('page.info', { page: S.detailPage + 1, total: totalPages });
  el.detailPrev.disabled = S.detailPage === 0;
  el.detailNext.disabled = (S.detailPage + 1) * PAGE_SIZE >= S.detailTotal;
}

function renderDetailEvents(events) {
  const tbody = document.getElementById('detail-events-body');
  if (!events.length) {
    tbody.innerHTML =
      `<tr><td colspan="6" class="empty">${t('empty.eventsShip')}</td></tr>`;
    return;
  }

  const visits = [];
  const asc = [...events].reverse();
  let pending = null;
  for (const ev of asc) {
    if (ev.event_type === 'arrived') {
      pending = ev;
    } else if (ev.event_type === 'departed' && pending) {
      const ms = new Date(ev.ts) - new Date(pending.ts);
      const delta =
        ev.draught != null && pending.draught != null ? ev.draught - pending.draught : null;
      visits.push({ arrival: pending, departure: ev, ms, delta });
      pending = null;
    }
  }
  if (pending) visits.push({ arrival: pending, departure: null, ms: null, delta: null });
  visits.reverse();

  tbody.innerHTML = visits
    .map(({ arrival, departure, ms, delta }) => {
      let draughtStr = '—';
      if (delta != null) {
        const val = delta.toFixed(1);
        draughtStr =
          delta > 0
            ? `<span class="delta-up">${t('draught.load', { val: '+' + val })}</span>`
            : `<span class="delta-down">${t('draught.unload', { val })}</span>`;
      }
      const depRow = departure
        ? `
      <tr>
        <td><span class="event-badge departed">${t('event.departed')}</span></td>
        <td>${escHtml(departure.area_name || departure.area) || '—'}</td>
        <td>${formatTime(departure.ts)}</td>
        <td>${escHtml(departure.destination_label || departure.destination) || '—'}</td>
        <td>${departure.draught != null ? departure.draught.toFixed(1) + ' m' : '—'} ${draughtStr}</td>
        <td>—</td>
      </tr>`
        : '';
      return `
      <tr>
        <td><span class="event-badge arrived">${t('event.arrived')}</span></td>
        <td>${escHtml(arrival.area_name || arrival.area) || '—'}</td>
        <td>${formatTime(arrival.ts)}</td>
        <td>${escHtml(arrival.destination_label || arrival.destination) || '—'}</td>
        <td>${arrival.draught != null ? arrival.draught.toFixed(1) + ' m' : '—'}</td>
        <td>${departure ? formatDuration(ms) : `<span class="in-porto">${t('event.inPort')}</span>`}</td>
      </tr>${depRow}`;
    })
    .join('');
}

// Confirmed ship-to-ship rendezvous involving this vessel. Hidden when none.
// Each row links to the partner ship's detail view.
function renderRendezvous(list) {
  const section = document.getElementById('rendezvous-section');
  const tbody = document.getElementById('detail-rendezvous-body');
  if (!section || !tbody) return;
  if (!list.length) {
    section.classList.add('hidden');
    tbody.innerHTML = '';
    return;
  }
  section.classList.remove('hidden');
  tbody.innerHTML = list
    .map((r) => {
      const dist = r.min_dist_m != null ? `${Math.round(r.min_dist_m)} m` : '—';
      const ongoing = r.ended_at ? '' : ` <span class="in-porto">(${t('rendezvous.ongoing')})</span>`;
      const name = escHtml(r.other_name || String(r.other));
      return `
      <tr class="rdv-row" data-other="${r.other}" style="cursor:pointer">
        <td>${name} <span class="detail-mmsi">${r.other}</span></td>
        <td>${formatTime(r.started_at)}${ongoing}</td>
        <td>${dist}</td>
        <td>${escHtml(r.area)}</td>
      </tr>`;
    })
    .join('');
  tbody.querySelectorAll('.rdv-row').forEach((tr) => {
    tr.addEventListener('click', () => {
      const other = Number(tr.dataset.other);
      if (Number.isFinite(other)) showView('detail', other);
    });
  });
}

export function renderDetailInfoBar(ship, latestArrival) {
  if (!ship) {
    el.detailInfoBar.innerHTML = '';
    return;
  }
  const posVal =
    ship.last_latitude != null && ship.last_longitude != null
      ? formatLatLon(ship.last_latitude, ship.last_longitude)
      : '—';
  const dimLen = ship.dim_bow != null && ship.dim_stern != null ? ship.dim_bow + ship.dim_stern + ' m' : '—';
  const dimBeam =
    ship.dim_port != null && ship.dim_starboard != null ? ship.dim_port + ship.dim_starboard + ' m' : '—';
  const stayDuration = latestArrival
    ? formatDuration(new Date(ship.last_seen_at) - new Date(latestArrival.ts))
    : '—';
  const typeHtml = shipTypeBadge(ship.ship_type);

  const items = [
    [t('info.riskScore'),  riskBadge(ship.risk)],
    [t('info.shipType'),   typeHtml],
    [t('info.cargoType') + eqInfoIcon(t('info.cargoType'), t('info.cargoTypeHelp')),  cargoTypeHtml(ship.risk?.cargo)],
    [t('info.loadState') + eqInfoIcon(t('info.loadState'), t('info.loadStateHelp')),  loadStateHtml(ship.risk?.cargo?.loadState)],
    [t('info.callSign'),   escHtml(ship.call_sign) || '—'],
    [t('info.imo'),        ship.imo_number || '—'],
    [t('info.dest'),       destClickableHtml(ship)],
    [t('info.eta'),        escHtml(ship.eta) || '—'],
    [t('info.maxDraught'), ship.max_draught != null ? ship.max_draught.toFixed(1) + ' m' : '—'],
    [t('info.length'),     dimLen],
    [t('info.beam'),       dimBeam],
    [t('info.sog'),        ship.last_sog != null ? ship.last_sog.toFixed(1) + ' kn' : '—'],
    [t('info.cog'),        ship.last_cog != null ? ship.last_cog.toFixed(1) + '°' : '—'],
    [t('info.navStatus'),  navStatus(ship.last_navigational_status)],
    [t('info.direction'),  directionBadge(ship.direction)],
    [t('info.inPort'),     ship.in_port ? `<span class="port-badge">${t('info.inPortYes')}</span>` : t('info.inPortNo')],
    [t('info.position'),   posVal],
    [t('info.stayDur'),    stayDuration],
    [t('info.firstSeen'),  formatTime(ship.first_seen_at)],
    [t('info.lastSeen'),   formatTime(ship.last_seen_at)],
  ];
  el.detailInfoBar.innerHTML =
    items
      .map(
        ([label, val]) => `
    <div class="info-item">
      <span class="info-label">${label}</span>
      <span class="info-val">${val}</span>
    </div>
  `
      )
      .join('') + riskFactorsHtml(ship.risk);
}

// ── Clickable destination + info popover ────────────────────────────────────
// A destination string, wherever it's shown (info bar, SF/MST scraped panels…),
// is a button; clicking it opens a popover with the expanded LOCODE meaning
// (code, port, country) and a link to OpenStreetMap — exact marker when we have
// the destination's coordinates, otherwise a name search. Coordinates/name are
// resolved: reused from the current ship's already-mapped AIS destination when
// it's the same value, else fetched from /api/locode/resolve. See
// src/services/locode.js + data/locode-coords.json.
const LOCODE_RE = /^([A-Z]{2})\s?([A-Z0-9]{3})$/;
function parseDest(raw) {
  const m = LOCODE_RE.exec((raw || '').trim().toUpperCase());
  return m ? { isLocode: true, cc: m[1], code: m[1] + m[2] } : { isLocode: false };
}
function destCountryName(cc) {
  try {
    const dn = new Intl.DisplayNames([getLang() === 'en' ? 'en' : 'it'], { type: 'region' });
    const n = dn.of(cc);
    return n && n !== cc ? n : null;
  } catch { return null; }
}
// Normalize a destination for equality ("IT GOA" === "ITGOA").
const destNorm = (s) => (s || '').trim().toUpperCase().replace(/\s+/g, '');

// Generic clickable destination cell (data-dest carries the raw string; the
// popover resolves name/coords on open). `display` is what's shown.
function destBtnHtml(raw, display) {
  if (!raw) return escHtml(display || '') || '—';
  return `<button type="button" class="dest-clickable" data-dest="${escHtml(raw)}" title="${escHtml(t('dest.clickHint'))}">${escHtml(display || raw)} <span class="dest-caret">ⓘ</span></button>`;
}
// Info-bar destination: show the resolved label, click resolves the rest.
function destClickableHtml(ship) {
  if (!ship.destination) return '—';
  return destBtnHtml(ship.destination, ship.destination_label || ship.destination);
}
// Destination-field labels used by the scraped panels (SF/MST) → made clickable.
const DEST_LABELS = new Set(['Destinazione', 'Destination', 'Porto di destinazione']);

// Resolve a raw destination to { name, coords }. Fast path: the open ship's AIS
// destination is usually the same declared value → reuse its already-mapped
// label/coords (no request). Otherwise ask the server (cached).
const _destCache = new Map();
async function fetchResolve(raw) {
  const key = destNorm(raw);
  if (_destCache.has(key)) return _destCache.get(key);
  let r = null;
  try { r = await api(`/api/locode/resolve?q=${encodeURIComponent(raw)}`); } catch { r = null; }
  _destCache.set(key, r);
  return r;
}
async function resolveDest(raw) {
  const ds = S.detailShipData;
  let name = null, coords = null;
  if (ds && ds.destination && destNorm(ds.destination) === destNorm(raw)) {
    // destination_label is the RESOLVED port name, or the raw string when the
    // code wasn't in the dictionary — treat the latter as "no name" so a plain
    // 5-char word (e.g. "GENOA") isn't mistaken for a LOCODE.
    const lbl = ds.destination_label;
    if (lbl && destNorm(lbl) !== destNorm(raw)) name = lbl;
    if (Array.isArray(ds.destination_coords)) coords = ds.destination_coords;
  }
  if (!name || !coords) {
    const r = await fetchResolve(raw); // r.name is null unless a known LOCODE
    if (r) { if (!name) name = r.name; if (!coords && Array.isArray(r.coords)) coords = r.coords; }
  }
  return { name, coords };
}

let _destPopover = null;
let _destToken = 0;
function closeDestPopover() {
  _destToken++; // abort any in-flight open
  if (_destPopover) { _destPopover.remove(); _destPopover = null; }
}
async function openDestPopover(btn) {
  closeDestPopover();
  const token = _destToken;
  const raw = btn.dataset.dest || '';
  const { name, coords } = await resolveDest(raw);
  if (token !== _destToken) return; // superseded or closed while resolving

  const info = parseDest(raw);
  const hasCoords = Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1]);
  const hasName = !!name && (!info.isLocode || name.trim().toUpperCase() !== info.code);
  // Treat as a LOCODE only when it actually resolved (known name or coordinates)
  // — a bare 5-char word matches the format but isn't a real code.
  const isLocode = info.isLocode && (hasName || hasCoords);
  const cn = isLocode ? destCountryName(info.cc) : null;

  const rows = [];
  if (isLocode) {
    rows.push(`<div class="dp-row"><span class="dp-k">${t('dest.code')}</span><span class="dp-v">${escHtml(info.code)}</span></div>`);
    if (hasName) rows.push(`<div class="dp-row"><span class="dp-k">${t('dest.port')}</span><span class="dp-v">${escHtml(name)}</span></div>`);
    if (cn) rows.push(`<div class="dp-row"><span class="dp-k">${t('dest.country')}</span><span class="dp-v">${escHtml(cn)}</span></div>`);
    if (hasCoords) rows.push(`<div class="dp-row"><span class="dp-k">${t('dest.coords')}</span><span class="dp-v">${coords[0].toFixed(4)}°, ${coords[1].toFixed(4)}°</span></div>`);
  } else {
    rows.push(`<div class="dp-row"><span class="dp-v">${escHtml(raw)}</span></div>`);
    rows.push(`<div class="dp-note">${t('dest.notLocode')}</div>`);
  }

  // OSM link: exact marker when we have coordinates, else a name search for a
  // recognized port (no button for free-text non-places).
  let osm = '';
  if (hasCoords) {
    const url = `https://www.openstreetmap.org/?mlat=${coords[0]}&mlon=${coords[1]}#map=12/${coords[0]}/${coords[1]}`;
    osm = `<a class="dp-osm" href="${url}" target="_blank" rel="noopener">🗺 ${t('dest.openOsm')}</a>`;
  } else if (hasName) {
    const q = encodeURIComponent(cn ? `${name}, ${cn}` : name);
    osm = `<a class="dp-osm" href="https://www.openstreetmap.org/search?query=${q}" target="_blank" rel="noopener">🗺 ${t('dest.openOsmSearch')}</a>`;
  }

  const pop = document.createElement('div');
  pop.className = 'dest-popover';
  pop.innerHTML = rows.join('') + osm;
  pop._forBtn = btn;
  document.body.appendChild(pop);

  const r = btn.getBoundingClientRect();
  let left = r.left;
  const top = r.bottom + 6;
  const pw = pop.offsetWidth;
  if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
  if (left < 8) left = 8;
  pop.style.top = `${top}px`;
  pop.style.left = `${left}px`;
  _destPopover = pop;
}

// One document-level delegate: toggles the popover for any .dest-clickable
// (info bar, scraped panels, …); an outside click or Escape closes it.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.dest-clickable');
  if (btn) {
    e.stopPropagation();
    if (_destPopover && _destPopover._forBtn === btn) closeDestPopover();
    else openDestPopover(btn);
    return;
  }
  if (_destPopover && !_destPopover.contains(e.target)) closeDestPopover();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDestPopover(); });

// ── Risk-score history chart ───────────────────────────────────────────────────
function renderRiskHistory(history) {
  const elc = document.getElementById('risk-history-chart');
  if (!elc) return;
  if (!history || history.length < 2) {
    elc.innerHTML = `<p class="empty">${t('detail.riskHistoryEmpty')}</p>`;
    return;
  }
  const bars = history
    .map((h) => {
      const cls = riskClass(h.score);
      const ht = Math.max(2, Math.min(100, Math.round(h.score)));
      return `<div class="rh-bar-wrap" title="${escHtml(formatTime(h.ts))} · ${h.score}/100">
        <div class="rh-bar ${cls}" style="height:${ht}%"></div>
      </div>`;
    })
    .join('');
  const first = history[0];
  const last = history[history.length - 1];
  const delta = last.score - first.score;
  const trendStr = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : '▬ 0';
  const trendCls = delta > 0 ? 'rh-up' : delta < 0 ? 'rh-down' : '';
  elc.innerHTML = `<div class="rh-bars">${bars}</div>
    <div class="rh-legend">
      <span>${formatTime(first.ts)}</span>
      <span class="rh-trend ${trendCls}">${t('detail.riskTrend', { trend: trendStr })}</span>
      <span>${formatTime(last.ts)}</span>
    </div>`;
}

function riskFactorsHtml(risk) {
  if (!risk) return '';
  const factors = risk.factors || [];
  const body = factors.length
    ? factors
        .map(
          (f) =>
            `<li><span class="rf-pts ${riskClass(risk.score)}">+${f.points}</span> ${escHtml(f.label)}</li>`
        )
        .join('')
    : `<li class="rf-none">${t('risk.noAnomalies')}</li>`;
  return `
    <div class="info-item risk-factors">
      <span class="info-label">${t('info.riskLabel', { score: risk.score })}</span>
      <ul class="rf-list">${body}</ul>
    </div>`;
}

// ── Sanctions match detail panel ─────────────────────────────────────────────
// Shown only when the vessel is actually listed (risk.sanctionMatch present).
// Combines the concrete match (source / programme / matched field) with a short
// explanation of the regime and a reliability disclaimer, plus a deep link to
// the official entity profile when we captured its id.
export function renderSanctionsSection(risk) {
  const sec = el.sanctionsDataSection;
  if (!sec) return;
  const m = risk && risk.sanctionMatch;
  if (!m) {
    sec.classList.add('hidden');
    el.sanctionsDataBody.innerHTML = '';
    return;
  }
  const rows = [
    [t('sanctions.list'), m.source],
    [t('sanctions.program'), m.program],
    [t('sanctions.matchedOn'), m.matchedOnLabel || m.matchedOn],
    [t('sanctions.listedName'), m.listedName],
    [t('sanctions.flag'), m.flag],
    [t('sanctions.owner'), m.owner],
  ];
  if (m.aliases && m.aliases.length) rows.push([t('sanctions.aliases'), m.aliases.join(', ')]);
  const table =
    `<table class="vf-table">${rows
      .map(
        ([label, value]) =>
          `<tr><td class="vf-td-label">${escHtml(label)}</td><td class="vf-td-val">${escHtml(value) || '—'}</td></tr>`
      )
      .join('')}</table>`;
  // Regime explanation: regime-specific text when known, generic fallback otherwise.
  const known = ['ofac', 'eu', 'uk', 'un'];
  const concept = t(known.includes(m.sourceKey) ? `sanctions.concept.${m.sourceKey}` : 'sanctions.concept.generic');
  // Disclaimer: a name-only match is the weakest signal (homonyms → false positives).
  const disclaimer =
    m.matchedOn === 'name' ? t('sanctions.disclaimerName') : t('sanctions.disclaimerStrong');
  const link = m.url
    ? `<a class="btn btn-secondary btn-sm sanction-link" href="${escHtml(m.url)}" target="_blank" rel="noopener noreferrer">${t('sanctions.openProfile')} ↗</a>`
    : '';
  el.sanctionsDataBody.innerHTML = `
    <p class="sanction-lead">${t('sanctions.lead')}</p>
    ${table}
    <p class="sanction-concept">${concept}</p>
    <p class="sanction-disclaimer">⚠ ${disclaimer}</p>
    ${link}`;
  sec.classList.remove('hidden');
}

// ── Cross-provider aggregate (tab Generale) ──────────────────────────────────
// Merges the identity/specs fields every enrichment source can offer into one
// table: same value across providers → one row, multiple sources tagged; a
// real disagreement → one chip per distinct value, each tagged with its own
// source(s). Populated as each load*Data below resolves; reset on ship switch
// (resetProviderAggregate, called from views.js before the fetches start) so
// the previous ship's data never bleeds into the new one while loading.
const providerData = { vf: null, mt: null, sf: null, mst: null, eq: null, gfw: null };

const PROVIDER_NAME = {
  vf: 'VesselFinder', mt: 'MarineTraffic', sf: 'ShipFinder',
  mst: 'MyShipTracking', eq: 'Equasis', gfw: 'Global Fishing Watch',
};

function srcDot(key) {
  return `<span class="src-dot src-dot--${key}" data-tip="${escHtml(PROVIDER_NAME[key] || key)}"></span>`;
}

// VF's fields are open-set/scraped (see SCRAPE_LABEL_GLOSSARY above) — find a
// value by normalized label rather than an exact key.
function scrapeGet(data, ...normKeys) {
  for (const [label, value] of Object.entries(data || {})) {
    if (label.startsWith('_')) continue;
    if (normKeys.includes(scrapeNormLabel(label))) return String(value).trim();
  }
  return null;
}

function extractVf(data) {
  if (!data) return {};
  const out = {};
  const imoMmsi = scrapeGet(data, 'imo / mmsi');
  if (imoMmsi && imoMmsi.includes('/')) {
    const [imo, mmsi] = imoMmsi.split('/').map((s) => s.trim());
    if (imo) out.imo = imo;
    if (mmsi) out.mmsi = mmsi;
  }
  if (!out.name) out.name = scrapeGet(data, 'vessel name');
  if (!out.imo) out.imo = scrapeGet(data, 'imo number');
  if (!out.mmsi) out.mmsi = scrapeGet(data, 'mmsi');
  out.callsign = scrapeGet(data, 'callsign');
  out.flag = scrapeGet(data, 'flag') || scrapeGet(data, 'ais flag');
  out.type = scrapeGet(data, 'ship type') || scrapeGet(data, 'ais type');
  out.year = scrapeGet(data, 'year of build');
  out.length = scrapeGet(data, 'length overall');
  out.beam = scrapeGet(data, 'beam');
  out.draught = scrapeGet(data, 'draught');
  out.gt = scrapeGet(data, 'gross tonnage');
  out.dwt = scrapeGet(data, 'deadweight');
  return out;
}

// MT/SF/MST use their own fixed label sets (MT_FIELD_LABELS in
// marinetraffic.js; the put() calls in shipfinder.js / myshiptracking.js) —
// exact key lookups, no fuzzy matching needed.
function extractMt(data) {
  if (!data) return {};
  return {
    name: data['Nome'], imo: data['IMO'], mmsi: data['MMSI'], callsign: data['Nominativo'],
    flag: data['Bandiera'], type: data['Tipo'], year: data['Anno costruzione'],
    length: data['Lunghezza (m)'], beam: data['Larghezza (m)'],
    gt: data['Stazza lorda'], dwt: data['Portata lorda (DWT)'], homePort: data['Porto di armamento'],
  };
}
function extractSf(data) {
  if (!data) return {};
  return {
    name: data['Nome'], imo: data['IMO'], mmsi: data['MMSI'], callsign: data['Call Sign'],
    flag: data['Bandiera'], type: data['Tipo'], length: data['Lunghezza'],
    beam: data['Larghezza'], draught: data['Pescaggio'],
  };
}
function extractMst(data) {
  if (!data) return {};
  const out = {
    name: data['Nome'], imo: data['IMO'], mmsi: data['MMSI'], callsign: data['Call Sign'],
    flag: data['Bandiera'], type: data['Tipo'], draught: data['Pescaggio'],
  };
  // MST reports size as one combined "203 × 31 m" field instead of two.
  const m = data['Dimensioni'] && String(data['Dimensioni']).match(/(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)/);
  if (m) { out.length = m[1]; out.beam = m[2]; }
  return out;
}
function extractEquasis(data) {
  const p = (data && data.particulars) || {};
  return {
    name: p['Name'], imo: p['IMO number'], mmsi: p['MMSI'], callsign: p['Call Sign'],
    flag: p['Flag'], type: p['Type of ship'], year: p['Year of build'],
    gt: p['Gross tonnage'], dwt: p['DWT'], homePort: p['Port of registry'],
  };
}
function extractGfw(data) {
  const id = (data && data.identity) || {};
  return { name: id.shipname, imo: id.imo, mmsi: id.mmsi, callsign: id.callsign, flag: id.flag, type: id.type, year: id.year };
}

const AGG_EXTRACTORS = { vf: extractVf, mt: extractMt, sf: extractSf, mst: extractMst, eq: extractEquasis, gfw: extractGfw };
// Priority order for picking which spelling to display when sources agree.
const AGG_PROVIDER_ORDER = ['vf', 'mt', 'gfw', 'eq', 'sf', 'mst'];

// Only the fields shared by more than one provider (or otherwise worth
// reconciling) — live/dynamic fields (destination, ETA, nav status, current
// draught) are deliberately excluded: providers scrape at different times, so
// comparing them would flag staleness as a "conflict", not a real one.
const AGG_FIELDS = [
  { id: 'name', labelKey: 'agg.name', kind: 'text' },
  { id: 'imo', labelKey: 'agg.imo', kind: 'text' },
  { id: 'mmsi', labelKey: 'agg.mmsi', kind: 'text' },
  { id: 'callsign', labelKey: 'agg.callsign', kind: 'text' },
  { id: 'flag', labelKey: 'agg.flag', kind: 'flag' },
  { id: 'type', labelKey: 'agg.type', kind: 'text' },
  { id: 'year', labelKey: 'agg.year', kind: 'int' },
  { id: 'length', labelKey: 'agg.length', kind: 'num1' },
  { id: 'beam', labelKey: 'agg.beam', kind: 'num1' },
  { id: 'draught', labelKey: 'agg.draught', kind: 'num1' },
  { id: 'gt', labelKey: 'agg.gt', kind: 'int' },
  { id: 'dwt', labelKey: 'agg.dwt', kind: 'int' },
  { id: 'homePort', labelKey: 'agg.homePort', kind: 'text' },
];

// Deliberately not an exhaustive ISO-3166 table (same scope choice as
// ISO3_TO_NAME in gfw.js) — only the flags actually likely to show up need a
// name to compare against. An unmapped alpha-3 code just falls through to a
// raw lowercase compare, which fails "safe": it shows an extra source chip
// instead of silently merging two different flags into one.
const AGG_ISO3_TO_NAME = {
  PAN: 'panama', LBR: 'liberia', MHL: 'marshall islands', HKG: 'hong kong',
  SGP: 'singapore', MLT: 'malta', CHN: 'china', BHS: 'bahamas', GRC: 'greece',
  JPN: 'japan', GBR: 'united kingdom', CYP: 'cyprus', IMN: 'isle of man',
  IDN: 'indonesia', KOR: 'south korea', USA: 'united states', DNK: 'denmark',
  NOR: 'norway', ITA: 'italy', DEU: 'germany', IND: 'india', VNM: 'vietnam',
  NLD: 'netherlands', ATG: 'antigua and barbuda', CYM: 'cayman islands',
  BMU: 'bermuda', GIB: 'gibraltar', BEL: 'belgium', TUR: 'turkey',
  VUT: 'vanuatu', COM: 'comoros', PLW: 'palau', KHM: 'cambodia',
  COK: 'cook islands', TZA: 'tanzania', SLE: 'sierra leone', TGO: 'togo',
  MDA: 'moldova', MNG: 'mongolia', PRK: 'north korea', IRN: 'iran',
  SYR: 'syria', RUS: 'russia', CIV: 'ivory coast', FRA: 'france',
  ESP: 'spain', HRV: 'croatia', ALB: 'albania', MNE: 'montenegro',
};

function normalizeFlag(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^[A-Za-z]{2}$/.test(v)) {
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' }).of(v.toUpperCase()).toLowerCase();
    } catch { /* unknown code — fall through to raw compare */ }
  }
  if (/^[A-Za-z]{3}$/.test(v) && AGG_ISO3_TO_NAME[v.toUpperCase()]) return AGG_ISO3_TO_NAME[v.toUpperCase()];
  return v.toLowerCase();
}

// Normalize for the equality check only — the raw value is still what gets
// displayed. Numeric fields round (length/beam/draught to the nearest metre,
// year/GT/DWT to the nearest unit) so e.g. VF's "202.80" and SF's "203" agree.
function normalizeAggValue(kind, raw) {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  if (kind === 'flag') return normalizeFlag(v);
  if (kind === 'int' || kind === 'num1') {
    const n = parseFloat(v.replace(',', '.'));
    return Number.isFinite(n) ? String(Math.round(n)) : v.toLowerCase();
  }
  return v.toLowerCase().replace(/\s+/g, ' ');
}

function buildAggregateRows() {
  const perProvider = {};
  for (const key of Object.keys(AGG_EXTRACTORS)) perProvider[key] = AGG_EXTRACTORS[key](providerData[key]);

  const rows = [];
  for (const field of AGG_FIELDS) {
    const candidates = [];
    for (const key of AGG_PROVIDER_ORDER) {
      const raw = perProvider[key]?.[field.id];
      if (raw == null || String(raw).trim() === '') continue;
      candidates.push({ provider: key, raw: String(raw).trim(), norm: normalizeAggValue(field.kind, raw) });
    }
    if (!candidates.length) continue;
    const groups = new Map();
    for (const c of candidates) {
      if (!groups.has(c.norm)) groups.set(c.norm, []);
      groups.get(c.norm).push(c);
    }
    rows.push({ field, groups: [...groups.values()] });
  }
  return rows;
}

// One chip per distinct value: the most readable spelling among its sources
// (prefer a full word over a bare code) plus one dot per contributing source.
function aggValueChip(group) {
  const best = group.find((c) => c.raw.length > 3) || group[0];
  return `<span class="agg-value-chip">${escHtml(best.raw)}${group.map((c) => srcDot(c.provider)).join('')}</span>`;
}

function renderAggregateTable() {
  const rows = buildAggregateRows();
  if (!rows.length) {
    el.aggDataSection.classList.add('hidden');
    return;
  }
  const trs = rows
    .map(({ field, groups }) => {
      const conflict = groups.length > 1;
      return `<tr>
        <td class="vf-td-label">${t(field.labelKey)}</td>
        <td class="vf-td-val agg-td-val${conflict ? ' agg-conflict' : ''}"><span class="agg-value-group">${groups.map(aggValueChip).join('')}</span></td>
      </tr>`;
    })
    .join('');
  el.aggDataBody.innerHTML = `<table class="vf-table">${trs}</table>`;
  el.aggDataSection.classList.remove('hidden');
}

// Called from views.js right before opening a ship, so the previous ship's
// aggregate never flashes while the new one's provider fetches are in flight.
export function resetProviderAggregate() {
  for (const k of Object.keys(providerData)) providerData[k] = null;
  el.aggDataSection.classList.add('hidden');
}

// Called from views.js once every provider fetch for the open ship resolves.
export function refreshProviderAggregate() {
  renderAggregateTable();
}

// ── Scraped data (VesselFinder / MarineTraffic) ──────────────────────────────
export function invalidateDetailMap() {
  setTimeout(() => { if (S.aisMap) S.aisMap.invalidateSize(); }, 50);
}

export async function loadVfData(mmsi) {
  if (!S.importVfData) {
    el.vfDataSection.classList.add('hidden');
    return;
  }
  el.vfDataSection.classList.remove('hidden');
  invalidateDetailMap();
  el.vfCacheBadge.classList.add('hidden');
  el.vfDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingVf')}</p>`;
  try {
    const result = await api(`/api/ships/${mmsi}/vfdata`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.vfDataSection.classList.add('hidden');
      invalidateDetailMap();
      return;
    }
    if (result.error && !result.data) {
      el.vfDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      return;
    }
    if (result.cachedAt) {
      el.vfCacheBadge.textContent = `${result.cached ? t('scrape.cache') : t('scrape.updated')} · ${formatTime(result.cachedAt)}`;
      el.vfCacheBadge.classList.remove('hidden');
    }
    renderScrapedData(el.vfDataBody, result.data);
    providerData.vf = result.data;
    invalidateDetailMap();
  } catch {
    el.vfDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
  }
}

export async function loadMtData(mmsi) {
  if (!S.importMtData) {
    el.mtDataSection.classList.add('hidden');
    return;
  }
  el.mtDataSection.classList.remove('hidden');
  el.mtCacheBadge.classList.add('hidden');
  el.mtDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingMt')}</p>`;
  try {
    const result = await api(`/api/ships/${mmsi}/mtdata`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.mtDataSection.classList.add('hidden');
      return;
    }
    if (result.shipId && S.detailMmsi === mmsi) {
      el.btnMtDetail.href = `https://www.marinetraffic.com/it/ais/details/ships/shipid:${result.shipId}`;
    }
    if (result.error && !result.data) {
      el.mtDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      return;
    }
    if (result.cachedAt) {
      el.mtCacheBadge.textContent = `${result.cached ? t('scrape.cache') : t('scrape.updated')} · ${formatTime(result.cachedAt)}`;
      el.mtCacheBadge.classList.remove('hidden');
    }
    renderScrapedData(el.mtDataBody, result.data);
    providerData.mt = result.data;
    invalidateDetailMap();
  } catch {
    el.mtDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
  }
}

// ── ShipFinder data (static fallback + last-known scraped positions) ─────────
// Renders the static panel like VF/MT, and draws any stored scraped positions as
// distinct markers on the detail map. Does NOT force a fresh position scrape — the
// "Localizza" button (locateSf) and the background stale-follow sweep do that.
export async function loadSfData(mmsi) {
  if (!S.importSfData) {
    el.sfDataSection.classList.add('hidden');
    if (el.btnSfDetail) el.btnSfDetail.classList.add('hidden');
    return;
  }
  el.sfDataSection.classList.remove('hidden');
  if (el.btnSfDetail) {
    el.btnSfDetail.href = `https://www.shipfinder.com/ship/detail/mmsi/${mmsi}`;
    el.btnSfDetail.classList.remove('hidden');
  }
  el.sfCacheBadge.classList.add('hidden');
  el.sfDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingSf')}</p>`;
  try {
    const result = await api(`/api/ships/${mmsi}/sfdata`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.sfDataSection.classList.add('hidden');
      return;
    }
    S.sfPositions = result.positions || [];
    renderSfPositions(result.positions);
    if (result.error && !result.data) {
      el.sfDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      return;
    }
    if (result.cachedAt) {
      el.sfCacheBadge.textContent = `${result.cached ? t('scrape.cache') : t('scrape.updated')} · ${formatTime(result.cachedAt)}`;
      el.sfCacheBadge.classList.remove('hidden');
    }
    renderScrapedData(el.sfDataBody, result.data);
    providerData.sf = result.data;
    renderSfPositionBlock(result.positions); // show last-known position at top of panel
    invalidateDetailMap();
  } catch {
    el.sfDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
  }
}

// Latest scraped position rendered as a readable line at the top of the SF panel,
// so the user sees the coordinates (and that the lookup succeeded), not just a map
// marker. Replaces any previous block. Returns '' when there's no position.
function sfPositionHtml(positions) {
  if (!positions || !positions.length) return '';
  const p = positions[positions.length - 1];
  if (p.lat == null || p.lon == null) return '';
  const sog = p.sog != null ? `${Number(p.sog).toFixed(1)} kn` : '—';
  const cog = p.cog != null && p.cog <= 360 ? `${Number(p.cog).toFixed(0)}°` : '—';
  return `<div id="sf-position-block" class="sf-position">
    <span class="sf-position-label">📍 ${t('scrape.sfPosition')}</span>
    <span class="sf-position-coords">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</span>
    <span class="sf-position-meta">SOG ${sog} · COG ${cog} · ${formatTime(p.received_at)}</span>
  </div>`;
}

function renderSfPositionBlock(positions) {
  const existing = document.getElementById('sf-position-block');
  if (existing) existing.remove();
  const html = sfPositionHtml(positions);
  if (html) el.sfDataBody.insertAdjacentHTML('afterbegin', html);
}

// Manual "Localizza via ShipFinder": force a live position scrape, drop the fresh
// marker on the map, update the panel position block, and toast the outcome.
export async function locateSf(mmsi) {
  if (!S.importSfData || mmsi == null) return;
  el.btnSfLocate.disabled = true;
  const prev = el.btnSfLocate.textContent;
  el.btnSfLocate.textContent = t('scrape.locating');
  try {
    const result = await api(`/api/ships/${mmsi}/sflocate`, 'POST');
    if (result.error) {
      showAlert(t('scrape.sfLocateFailed'), escHtml(result.error));
      return;
    }
    if (!result.position) {
      showAlert(t('scrape.sfLocateFailed'), t('scrape.sfNoPosition'));
      return;
    }
    const p = result.position;
    if (S.detailMmsi === mmsi) {
      S.sfPositions = result.positions || [];
      renderSfPositions(result.positions, { focus: true });
      renderSfPositionBlock(result.positions);
    }
    showAlert(
      t('scrape.sfLocated'),
      `${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)} · ${formatTime(p.received_at)}`
    );
  } catch {
    showAlert(t('scrape.sfLocateFailed'), t('scrape.error'));
  } finally {
    el.btnSfLocate.disabled = false;
    el.btnSfLocate.textContent = prev;
  }
}

// ── MyShipTracking data (mirror of the ShipFinder block — second position backup) ──
export async function loadMstData(mmsi) {
  if (!S.importMstData) {
    el.mstDataSection.classList.add('hidden');
    if (el.btnMstDetail) el.btnMstDetail.classList.add('hidden');
    return;
  }
  el.mstDataSection.classList.remove('hidden');
  if (el.btnMstDetail) {
    el.btnMstDetail.href = `https://www.myshiptracking.com/vessels/mmsi-${mmsi}`;
    el.btnMstDetail.classList.remove('hidden');
  }
  el.mstCacheBadge.classList.add('hidden');
  el.mstDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingMst')}</p>`;
  try {
    const result = await api(`/api/ships/${mmsi}/mstdata`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.mstDataSection.classList.add('hidden');
      return;
    }
    S.mstPositions = result.positions || [];
    renderMstPositions(result.positions);
    if (result.error && !result.data) {
      el.mstDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      return;
    }
    if (result.cachedAt) {
      el.mstCacheBadge.textContent = `${result.cached ? t('scrape.cache') : t('scrape.updated')} · ${formatTime(result.cachedAt)}`;
      el.mstCacheBadge.classList.remove('hidden');
    }
    renderScrapedData(el.mstDataBody, result.data);
    providerData.mst = result.data;
    renderMstPositionBlock(result.positions);
    invalidateDetailMap();
  } catch {
    el.mstDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
  }
}

function mstPositionHtml(positions) {
  if (!positions || !positions.length) return '';
  const p = positions[positions.length - 1];
  if (p.lat == null || p.lon == null) return '';
  const sog = p.sog != null ? `${Number(p.sog).toFixed(1)} kn` : '—';
  const cog = p.cog != null && p.cog <= 360 ? `${Number(p.cog).toFixed(0)}°` : '—';
  return `<div id="mst-position-block" class="sf-position">
    <span class="sf-position-label">📍 ${t('scrape.mstPosition')}</span>
    <span class="sf-position-coords">${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</span>
    <span class="sf-position-meta">SOG ${sog} · COG ${cog} · ${formatTime(p.received_at)}</span>
  </div>`;
}

function renderMstPositionBlock(positions) {
  const existing = document.getElementById('mst-position-block');
  if (existing) existing.remove();
  const html = mstPositionHtml(positions);
  if (html) el.mstDataBody.insertAdjacentHTML('afterbegin', html);
}

// Manual "Localizza via MyShipTracking": force a live position scrape, drop the
// fresh marker on the map, update the panel position block, and toast the outcome.
export async function locateMst(mmsi) {
  if (!S.importMstData || mmsi == null) return;
  el.btnMstLocate.disabled = true;
  const prev = el.btnMstLocate.textContent;
  el.btnMstLocate.textContent = t('scrape.locating');
  try {
    const result = await api(`/api/ships/${mmsi}/mstlocate`, 'POST');
    if (result.error) {
      showAlert(t('scrape.mstLocateFailed'), escHtml(result.error));
      return;
    }
    if (!result.position) {
      showAlert(t('scrape.mstLocateFailed'), t('scrape.mstNoPosition'));
      return;
    }
    const p = result.position;
    if (S.detailMmsi === mmsi) {
      S.mstPositions = result.positions || [];
      renderMstPositions(result.positions, { focus: true });
      renderMstPositionBlock(result.positions);
    }
    showAlert(
      t('scrape.mstLocated'),
      `${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)} · ${formatTime(p.received_at)}`
    );
  } catch {
    showAlert(t('scrape.mstLocateFailed'), t('scrape.error'));
  } finally {
    el.btnMstLocate.disabled = false;
    el.btnMstLocate.textContent = prev;
  }
}

// ── Equasis ownership data (manual, button-triggered) ────────────────────────
// `doFetch=false` (detail open): show cached data only, no network. If nothing
// is cached, just expose the fetch button. `doFetch=true` (button): run the live
// lookup, which the server caches permanently.
export async function loadEquasisData(mmsi, doFetch = false) {
  if (!S.importEquasis) {
    el.equasisDataSection.classList.add('hidden');
    return;
  }
  el.equasisDataSection.classList.remove('hidden');
  el.equasisCacheBadge.classList.add('hidden');
  if (doFetch) {
    el.btnEquasisFetch.disabled = true;
    el.equasisDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingEquasis')}</p>`;
  }
  try {
    const result = await api(`/api/ships/${mmsi}/equasis${doFetch ? '?fetch=1' : ''}`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.equasisDataSection.classList.add('hidden');
      return;
    }
    if (result.noImo) {
      // Ship never broadcast an IMO via AIS — Equasis can only query by IMO.
      // Hide the button: clicking it would only dead-end on the same error.
      el.equasisDataBody.innerHTML = `<p class="vf-empty">${t('scrape.equasisNoImo')}</p>`;
      el.btnEquasisFetch.classList.add('hidden');
      return;
    }
    if (result.error) {
      el.equasisDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      el.btnEquasisFetch.classList.remove('hidden');
      return;
    }
    if (!result.data) {
      // Nothing cached yet — invite the user to fetch.
      el.equasisDataBody.innerHTML = `<p class="vf-empty">${t('scrape.equasisHint')}</p>`;
      el.btnEquasisFetch.classList.remove('hidden');
      return;
    }
    if (result.cachedAt) {
      el.equasisCacheBadge.textContent = `${t('scrape.stored')} · ${formatTime(result.cachedAt)}`;
      el.equasisCacheBadge.classList.remove('hidden');
    }
    // Already have data: hide the button (lookup is "once").
    el.btnEquasisFetch.classList.add('hidden');
    renderEquasisData(el.equasisDataBody, result.data);
    providerData.eq = result.data;
    el.equasisDataSection.classList.remove('collapsed');
  } catch {
    el.equasisDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
    el.btnEquasisFetch.classList.remove('hidden');
  } finally {
    el.btnEquasisFetch.disabled = false;
  }
}

// One label/value <table> from a {label: value} map (used for particulars + risk).
// Glossary for the Equasis "Dati nave" (particulars) and "Performance / rischio"
// tables. Keys are the exact labels emitted by the scraper (see
// src/services/scrapers/equasis.js: PARTICULAR_LABELS, parseHeader, parseRisk).
// Values are i18n keys (public/locales/{it,en}.js, eq.help.*) — each entry
// becomes a hover "ⓘ" next to the label explaining the abbreviation.
const EQ_LABEL_GLOSSARY = {
  Name: 'eq.help.name',
  'IMO number': 'eq.help.imoNumber',
  Flag: 'eq.help.flag',
  'Call Sign': 'eq.help.callSign',
  MMSI: 'eq.help.mmsi',
  'Gross tonnage': 'eq.help.grossTonnage',
  DWT: 'eq.help.dwt',
  'Type of ship': 'eq.help.typeOfShip',
  'Year of build': 'eq.help.yearOfBuild',
  Status: 'eq.help.status',
  'Port of registry': 'eq.help.portOfRegistry',
  'Detenzioni (36 mesi)': 'eq.help.detentions36m',
  'Società di classe IACS': 'eq.help.iacsClass',
  'Performance Paris MOU': 'eq.help.parisMou',
  'Performance Tokyo MOU': 'eq.help.tokyoMou',
  'Targeting USCG': 'eq.help.targetingUscg',
};

// Glossary for cell *values* (open-set strings coming straight from Equasis).
// Scanned in order; the first matching regex wins, so more specific patterns
// (e.g. "non targeted", "Priority II") must precede the looser ones. `term` is
// a stable international label (White List, Priority I (USCG), ...) — kept as
// a literal, language-invariant; `def` is an i18n key (eq.value.*).
const EQ_VALUE_GLOSSARY = [
  { re: /(not|non)[-\s]?targeted/i, term: 'Non targeted', def: 'eq.value.notTargeted' },
  { re: /priority\s*(ii|2)\b/i, term: 'Priority II (USCG)', def: 'eq.value.priorityII' },
  { re: /priority\s*(i|1)\b/i, term: 'Priority I (USCG)', def: 'eq.value.priorityI' },
  { re: /targeted/i, term: 'Targeted flag', def: 'eq.value.targetedFlag' },
  { re: /bunkering/i, term: 'Bunkering Tanker', def: 'eq.value.bunkering' },
  { re: /\bwhite\b/i, term: 'White List', def: 'eq.value.whiteList' },
  { re: /\bgr[ae]y\b/i, term: 'Grey List', def: 'eq.value.greyList' },
  { re: /\bblack\b/i, term: 'Black List', def: 'eq.value.blackList' },
];

function eqInfoIcon(term, def) {
  if (!def) return '';
  return ` <span class="eq-info" data-term="${escHtml(term)}" data-tip="${escHtml(def)}" aria-label="${escHtml(term)}: ${escHtml(def)}" role="img" tabindex="0">ⓘ</span>`;
}
function eqLabelInfo(label) {
  const key = EQ_LABEL_GLOSSARY[label];
  return eqInfoIcon(label, key ? t(key) : null);
}
function eqValueInfo(value) {
  if (!value) return '';
  const hit = EQ_VALUE_GLOSSARY.find((g) => g.re.test(value));
  return hit ? eqInfoIcon(hit.term, t(hit.def)) : '';
}

function eqKvTable(titleKey, map) {
  const entries = Object.entries(map || {});
  if (!entries.length) return '';
  const rows = entries
    .map(
      ([label, value]) => `
      <tr>
        <td class="vf-td-label">${escHtml(label)}${eqLabelInfo(label)}</td>
        <td class="vf-td-val">${escHtml(value)}${eqValueInfo(value)}</td>
      </tr>`
    )
    .join('');
  return `<h4 class="eq-subtitle">${t(titleKey)}</h4><table class="vf-table">${rows}</table>`;
}

function renderEquasisData(container, data) {
  const mgmt = (data && data.management) || [];
  const particulars = (data && data.particulars) || {};
  const classification = (data && data.classification) || [];
  const pi = (data && data.pi) || [];
  const risk = (data && data.risk) || {};
  const positions = (data && data.positions) || [];
  const anything = mgmt.length || Object.keys(particulars).length || classification.length
    || pi.length || Object.keys(risk).length || positions.length;
  if (!anything) {
    container.innerHTML = `<p class="vf-empty">${t('scrape.noData')}</p>`;
    return;
  }
  let html = '';
  if (mgmt.length) {
    const rows = mgmt
      .map(
        (m) => `
      <tr>
        <td class="vf-td-label">${escHtml(m.role)}</td>
        <td class="vf-td-val">${escHtml(m.company)}${m.address ? `<br><span class="eq-addr">${escHtml(m.address)}</span>` : ''}${m.date ? `<br><span class="eq-date">${escHtml(m.date)}</span>` : ''}</td>
      </tr>`
      )
      .join('');
    html += `<h4 class="eq-subtitle">${t('scrape.equasisMgmt')}</h4><table class="vf-table">${rows}</table>`;
  }
  html += eqKvTable('scrape.equasisParticulars', particulars);
  if (classification.length) {
    const rows = classification
      .map(
        (c) => `
      <tr>
        <td class="vf-td-label">${escHtml(c.society)}</td>
        <td class="vf-td-val">${escHtml(c.status)}${c.date ? `<br><span class="eq-date">${escHtml(c.date)}</span>` : ''}${c.reason ? `<br><span class="eq-addr">${escHtml(c.reason)}</span>` : ''}</td>
      </tr>`
      )
      .join('');
    html += `<h4 class="eq-subtitle">${t('scrape.equasisClass')}</h4><table class="vf-table">${rows}</table>`;
  }
  if (pi.length) {
    const rows = pi
      .map(
        (c) => `
      <tr>
        <td class="vf-td-label">${escHtml(c.club)}</td>
        <td class="vf-td-val">${c.date ? escHtml(c.date) : ''}</td>
      </tr>`
      )
      .join('');
    html += `<h4 class="eq-subtitle">${t('scrape.equasisPI')}</h4><table class="vf-table">${rows}</table>`;
  }
  html += eqKvTable('scrape.equasisRisk', risk);
  if (positions.length) {
    const rows = positions
      .map(
        (p) => `
      <tr>
        <td class="vf-td-label">${escHtml(p.date)}</td>
        <td class="vf-td-val">${escHtml(p.area)}${p.source ? `<br><span class="eq-addr">${escHtml(p.source)}</span>` : ''}</td>
      </tr>`
      )
      .join('');
    html += `<h4 class="eq-subtitle">${t('scrape.equasisPositions')}</h4><table class="vf-table">${rows}</table>`;
  }
  container.innerHTML = html;
}

// ── Global Fishing Watch data (proactive: identity + behavioural events) ─────
// Loaded automatically on detail open (like VF/MT). The server serves the cache
// the background enrichment built and only fetches live on a cache miss.
export async function loadGfwData(mmsi) {
  if (!S.importGfw) {
    el.gfwDataSection.classList.add('hidden');
    return;
  }
  el.gfwDataSection.classList.remove('hidden');
  el.gfwCacheBadge.classList.add('hidden');
  el.gfwDataBody.innerHTML = `<p class="vf-loading">${t('scrape.loadingGfw')}</p>`;
  try {
    const result = await api(`/api/ships/${mmsi}/gfwdata`);
    if (S.detailMmsi !== mmsi) return; // navigated away; don't paint another ship's panel
    if (!result.enabled) {
      el.gfwDataSection.classList.add('hidden');
      return;
    }
    if (result.error && !result.data) {
      el.gfwDataBody.innerHTML = `<p class="vf-error">${t('scrape.errorFmt', { msg: escHtml(result.error) })}</p>`;
      return;
    }
    if (result.notFound) {
      el.gfwDataBody.innerHTML = `<p class="vf-empty">${t('scrape.gfwNotFound')}</p>`;
      return;
    }
    if (!result.data) {
      el.gfwDataSection.classList.add('hidden');
      return;
    }
    if (result.cachedAt) {
      el.gfwCacheBadge.textContent = `${result.cached ? t('scrape.cache') : t('scrape.updated')} · ${formatTime(result.cachedAt)}`;
      el.gfwCacheBadge.classList.remove('hidden');
    }
    renderGfwData(el.gfwDataBody, result.data);
    providerData.gfw = result.data;
  } catch {
    el.gfwDataBody.innerHTML = `<p class="vf-error">${t('scrape.error')}</p>`;
  }
}

// Glossary for the GFW identity field labels and event-section titles. Values
// are i18n keys (public/locales/{it,en}.js, gfw.help.*).
const GFW_IDENTITY_GLOSSARY = {
  flag: 'gfw.help.flag',
  type: 'gfw.help.type',
  year: 'gfw.help.year',
  callsign: 'gfw.help.callsign',
  imo: 'gfw.help.imo',
  mmsi: 'gfw.help.mmsi',
};
const GFW_SECTION_GLOSSARY = {
  'scrape.gfwEncounters': 'gfw.help.encounters',
  'scrape.gfwLoitering': 'gfw.help.loitering',
  'scrape.gfwPortVisits': 'gfw.help.portVisits',
  'scrape.gfwGaps': 'gfw.help.gaps',
};

// GFW identity row labels: i18n key per field (public/locales/{it,en}.js, gfw.label.*).
const GFW_IDENTITY_LABEL_KEY = {
  flag: 'gfw.label.flag', type: 'gfw.label.type', year: 'gfw.label.year',
  callsign: 'gfw.label.callsign', imo: 'gfw.label.imo', mmsi: 'gfw.label.mmsi', shipname: 'gfw.label.shipname',
};

function gfwPos(lat, lon) {
  if (lat == null || lon == null) return '';
  return `${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)}`;
}
function gfwDur(h) {
  return h == null ? '' : t('scrape.gfwHours', { h: Math.round(h) });
}

// Rows/page for the GFW event tables. A very active vessel can carry hundreds
// of events (see EVENT_MAX_TOTAL in gfw.js), so they're paginated client-side.
const GFW_PAGE_SIZE = 10;

// Sort + pagination state per event type. Persists across ship switches (same
// convention as activeSort/pastSort for the ship lists). Default: most recent
// first, i.e. sorted by the row's date column, descending.
const gfwTableState = {
  encounters: { col: 'date', dir: 'desc', page: 1 },
  loitering: { col: 'date', dir: 'desc', page: 1 },
  portVisits: { col: 'date', dir: 'desc', page: 1 },
  gaps: { col: 'date', dir: 'desc', page: 1 },
};

// Re-render target for sort/page click handlers (set on every renderGfwData call).
let lastGfwContainer = null;
let lastGfwData = null;

function gfwSortValue(col, r) {
  switch (col) {
    case 'date': return r.start ? new Date(r.start).getTime() : -Infinity;
    case 'duration': return r.durationH ?? -Infinity;
    case 'with': return (r.withName || r.withMmsi || '').toString().toLowerCase();
    case 'pos': return r.lat ?? -Infinity;
    case 'port': return (r.port || r.country || '').toLowerCase();
    default: return 0;
  }
}

function sortGfwRows(rows, col, dir) {
  const mul = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const av = gfwSortValue(col, a);
    const bv = gfwSortValue(col, b);
    if (av < bv) return -mul;
    if (av > bv) return mul;
    return 0;
  });
}

// One event table: sortable column headers (click to sort, click again to
// flip direction) + client-side pagination. `cols` is an array of
// { id (sort key / data-col), key (i18n label), get (row→cell html) }.
function gfwEventTable(type, titleKey, rows, cols) {
  if (!rows || !rows.length) return '';
  const state = gfwTableState[type];
  const sorted = sortGfwRows(rows, state.col, state.dir);
  const pages = Math.max(1, Math.ceil(sorted.length / GFW_PAGE_SIZE));
  state.page = Math.min(Math.max(1, state.page), pages);
  const start = (state.page - 1) * GFW_PAGE_SIZE;
  const pageRows = sorted.slice(start, start + GFW_PAGE_SIZE);

  const head = cols
    .map((c) => {
      const sortCls = c.id !== state.col ? '' : state.dir === 'asc' ? 'sort-asc' : 'sort-desc';
      return `<th data-col="${c.id}" class="${sortCls}">${t(c.key)}</th>`;
    })
    .join('');
  const body = pageRows
    .map((r) => `<tr>${cols.map((c) => `<td>${c.get(r)}</td>`).join('')}</tr>`)
    .join('');
  const sectionHelpKey = GFW_SECTION_GLOSSARY[titleKey];
  const info = eqInfoIcon(t(titleKey), sectionHelpKey ? t(sectionHelpKey) : null);
  const pager = sorted.length <= GFW_PAGE_SIZE ? '' : `
    <div class="gfw-pager" data-gfw-type="${type}">
      <button type="button" class="gfw-pager-btn" data-dir="-1" ${state.page <= 1 ? 'disabled' : ''}>‹ ${t('scrape.gfwPagePrev')}</button>
      <span class="gfw-pager-info">${t('scrape.gfwPageInfo', { page: state.page, pages, n: sorted.length })}</span>
      <button type="button" class="gfw-pager-btn" data-dir="1" ${state.page >= pages ? 'disabled' : ''}>${t('scrape.gfwPageNext')} ›</button>
    </div>`;
  return `<h4 class="eq-subtitle">${t(titleKey)}${info}</h4><table class="vf-table gfw-event-table" data-gfw-type="${type}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${pager}`;
}

// Delegate clicks on sortable headers and pager buttons, re-rendering the
// whole GFW section (cheap: at most EVENT_MAX_TOTAL rows per table).
function bindGfwTableInteractions(container) {
  container.querySelectorAll('table.gfw-event-table[data-gfw-type]').forEach((table) => {
    const type = table.dataset.gfwType;
    table.tHead.querySelectorAll('th[data-col]').forEach((th) => {
      th.addEventListener('click', () => {
        const state = gfwTableState[type];
        if (state.col === th.dataset.col) {
          state.dir = state.dir === 'asc' ? 'desc' : 'asc';
        } else {
          state.col = th.dataset.col;
          state.dir = 'asc';
        }
        state.page = 1;
        renderGfwData(lastGfwContainer, lastGfwData);
      });
    });
  });
  container.querySelectorAll('.gfw-pager[data-gfw-type]').forEach((pager) => {
    const type = pager.dataset.gfwType;
    pager.querySelectorAll('.gfw-pager-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        gfwTableState[type].page += Number(btn.dataset.dir);
        renderGfwData(lastGfwContainer, lastGfwData);
      });
    });
  });
}

function renderGfwData(container, data) {
  lastGfwContainer = container;
  lastGfwData = data;
  const identity = (data && data.identity) || {};
  const events = (data && data.events) || {};
  const enc = events.encounters || [];
  const loi = events.loitering || [];
  const prt = events.portVisits || [];
  const gaps = events.gaps || [];

  let html = '';

  // Identity table (only the fields GFW actually returned), each with a ⓘ hint.
  const idRows = Object.keys(GFW_IDENTITY_LABEL_KEY)
    .filter((k) => identity[k] != null && identity[k] !== '')
    .map((k) => {
      const label = t(GFW_IDENTITY_LABEL_KEY[k]);
      const info = eqInfoIcon(label, t(GFW_IDENTITY_GLOSSARY[k]));
      return `<tr><td class="vf-td-label">${escHtml(label)}${info}</td><td class="vf-td-val">${escHtml(String(identity[k]))}</td></tr>`;
    })
    .join('');
  if (idRows) {
    html += `<h4 class="eq-subtitle">${t('scrape.gfwIdentity')}</h4><table class="vf-table">${idRows}</table>`;
  }

  // Event tables (sortable, newest first by default; see gfwTableState).
  html += gfwEventTable('encounters', 'scrape.gfwEncounters', enc, [
    { id: 'date', key: 'scrape.gfwColDate', get: (r) => escHtml(formatTime(r.start)) },
    { id: 'duration', key: 'scrape.gfwColDuration', get: (r) => escHtml(gfwDur(r.durationH)) },
    { id: 'with', key: 'scrape.gfwColWith', get: (r) => escHtml(r.withName || r.withMmsi || '—') },
    { id: 'pos', key: 'scrape.gfwColPos', get: (r) => escHtml(gfwPos(r.lat, r.lon)) },
  ]);
  html += gfwEventTable('loitering', 'scrape.gfwLoitering', loi, [
    { id: 'date', key: 'scrape.gfwColDate', get: (r) => escHtml(formatTime(r.start)) },
    { id: 'duration', key: 'scrape.gfwColDuration', get: (r) => escHtml(gfwDur(r.durationH)) },
    { id: 'pos', key: 'scrape.gfwColPos', get: (r) => escHtml(gfwPos(r.lat, r.lon)) },
  ]);
  html += gfwEventTable('portVisits', 'scrape.gfwPortVisits', prt, [
    { id: 'date', key: 'scrape.gfwColDate', get: (r) => escHtml(formatTime(r.start)) },
    { id: 'port', key: 'scrape.gfwColPort', get: (r) => escHtml([r.port, r.country].filter(Boolean).join(', ') || '—') },
  ]);
  html += gfwEventTable('gaps', 'scrape.gfwGaps', gaps, [
    { id: 'date', key: 'scrape.gfwColDate', get: (r) => escHtml(formatTime(r.start)) },
    { id: 'duration', key: 'scrape.gfwColDuration', get: (r) => escHtml(gfwDur(r.durationH)) },
    { id: 'pos', key: 'scrape.gfwColPos', get: (r) => escHtml(gfwPos(r.lat, r.lon)) },
  ]);

  if (!enc.length && !loi.length && !prt.length && !gaps.length) {
    html += `<p class="vf-empty">${t('scrape.gfwNoEvents')}</p>`;
  }
  container.innerHTML = html;
  bindGfwTableInteractions(container);
}

// Glossary for the VesselFinder / MarineTraffic scraped tables. Labels are
// open-set (parseShipHtml in src/services/scrapers/http.js grabs every
// <tr><td>label</td><td>value</td></tr> on the page), so we match on a
// normalised key: lowercased, unit suffixes like "(m)" / "(t)" stripped,
// whitespace collapsed. See scrapeNormLabel.
// Values are i18n keys (public/locales/{it,en}.js, scrape.help.*).
const SCRAPE_LABEL_GLOSSARY = {
  'imo number': 'scrape.help.imoNumber',
  'imo / mmsi': 'scrape.help.imoMmsi',
  mmsi: 'scrape.help.mmsi',
  'vessel name': 'scrape.help.vesselName',
  'ship type': 'scrape.help.shipType',
  'ais type': 'scrape.help.aisType',
  flag: 'scrape.help.flag',
  'ais flag': 'scrape.help.aisFlag',
  'year of build': 'scrape.help.yearOfBuild',
  'length overall': 'scrape.help.lengthOverall',
  'length bp': 'scrape.help.lengthBp',
  beam: 'scrape.help.beam',
  draught: 'scrape.help.draught',
  'current draught': 'scrape.help.currentDraught',
  depth: 'scrape.help.depth',
  'gross tonnage': 'scrape.help.grossTonnage',
  'net tonnage': 'scrape.help.netTonnage',
  deadweight: 'scrape.help.deadweight',
  teu: 'scrape.help.teu',
  'crude oil': 'scrape.help.crudeOil',
  gas: 'scrape.help.gas',
  grain: 'scrape.help.grain',
  bale: 'scrape.help.bale',
  'ballast water': 'scrape.help.ballastWater',
  'fresh water': 'scrape.help.freshWater',
  builder: 'scrape.help.builder',
  'place of build': 'scrape.help.placeOfBuild',
  hull: 'scrape.help.hull',
  material: 'scrape.help.material',
  'engine builder': 'scrape.help.engineBuilder',
  'engine type': 'scrape.help.engineType',
  'engine power': 'scrape.help.enginePower',
  'fuel type': 'scrape.help.fuelType',
  'service speed': 'scrape.help.serviceSpeed',
  propeller: 'scrape.help.propeller',
  callsign: 'scrape.help.callsign',
  'navigation status': 'scrape.help.navigationStatus',
  destination: 'scrape.help.destination',
  eta: 'scrape.help.eta',
  'predicted eta': 'scrape.help.predictedEta',
  'distance / time': 'scrape.help.distanceTime',
  'distance / time to go': 'scrape.help.distanceTimeToGo',
  'course / speed': 'scrape.help.courseSpeed',
  'position received': 'scrape.help.positionReceived',
  'last port': 'scrape.help.lastPort',
  atd: 'scrape.help.atd',
  // MarineTraffic uses its own fixed Italian labels (see MT_FIELD_LABELS in
  // src/services/scrapers/marinetraffic.js), distinct from VesselFinder's.
  // 'mmsi' is already covered above and must not be repeated here.
  nome: 'scrape.help.nome',
  imo: 'scrape.help.imo',
  nominativo: 'scrape.help.nominativo',
  bandiera: 'scrape.help.bandiera',
  tipo: 'scrape.help.tipo',
  'stazza lorda': 'scrape.help.stazzaLorda',
  'portata lorda': 'scrape.help.portataLorda',
  lunghezza: 'scrape.help.lunghezza',
  larghezza: 'scrape.help.larghezza',
  'anno costruzione': 'scrape.help.annoCostruzione',
  stato: 'scrape.help.stato',
  'porto di armamento': 'scrape.help.portoDiArmamento',
};

function scrapeNormLabel(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '') // drop unit suffixes like "(m)", "(t)", "(kn)"
    .replace(/[:\s]+/g, ' ')
    .trim();
}
function scrapeLabelInfo(label) {
  const key = SCRAPE_LABEL_GLOSSARY[scrapeNormLabel(label)];
  return eqInfoIcon(label, key ? t(key) : null);
}

function renderScrapedData(container, data) {
  if (!data || !Object.keys(data).length) {
    container.innerHTML = `<p class="vf-empty">${t('scrape.noData')}</p>`;
    return;
  }
  const entries = Object.entries(data).filter(([k]) => !k.startsWith('_'));
  const rows = entries
    .map(
      ([label, value]) => `
    <tr>
      <td class="vf-td-label">${escHtml(label)}${scrapeLabelInfo(label)}</td>
      <td class="vf-td-val">${DEST_LABELS.has(label) && value ? destBtnHtml(value, value) : `${escHtml(value)}${eqValueInfo(value)}`}</td>
    </tr>`
    )
    .join('');
  container.innerHTML = `<table class="vf-table">${rows}</table>`;
}

// ── Printable ship report (PDF via browser print) ──────────────────────────────
async function generateReport(mmsi) {
  const prev = el.btnReportDetail?.textContent;
  if (el.btnReportDetail) el.btnReportDetail.disabled = true;
  try {
    const [ship, eventsData, historyData] = await Promise.all([
      api(`/api/ships/${mmsi}`),
      api(`/api/ships/${mmsi}/events`).catch(() => ({ events: [] })),
      api(`/api/ships/${mmsi}/risk-history`).catch(() => ({ history: [] })),
    ]);
    const risk = ship.risk || {};
    const bandLabel = { low: t('risk.lowLabel'), med: t('risk.medLabel'), high: t('risk.highLabel') }[risk.band] || '—';
    const bandColor = { low: '#1a7f37', med: '#9a6700', high: '#cf222e' }[risk.band] || '#666';

    const row = (label, val) => `<tr><th>${escHtml(label)}</th><td>${val == null || val === '' ? '—' : escHtml(val)}</td></tr>`;
    const dimLen = ship.dim_bow != null && ship.dim_stern != null ? ship.dim_bow + ship.dim_stern + ' m' : '—';
    const dimBeam = ship.dim_port != null && ship.dim_starboard != null ? ship.dim_port + ship.dim_starboard + ' m' : '—';
    const pos = ship.last_latitude != null && ship.last_longitude != null
      ? `${ship.last_latitude.toFixed(5)}, ${ship.last_longitude.toFixed(5)}`
      : '—';

    const infoRows = [
      row(t('info.shipType'), shipTypeLabel(ship.ship_type)),
      row(t('info.callSign'), ship.call_sign),
      row(t('info.imo'), ship.imo_number),
      row(t('info.dest'), ship.destination_label || ship.destination),
      row(t('info.eta'), ship.eta),
      row(t('info.maxDraught'), ship.max_draught != null ? ship.max_draught.toFixed(1) + ' m' : '—'),
      row(t('info.length'), dimLen),
      row(t('info.beam'), dimBeam),
      row(t('info.sog'), ship.last_sog != null ? ship.last_sog.toFixed(1) + ' kn' : '—'),
      row(t('info.cog'), ship.last_cog != null ? ship.last_cog.toFixed(1) + '°' : '—'),
      row(t('info.navStatus'), navStatus(ship.last_navigational_status)),
      row(t('info.inPort'), ship.in_port ? t('info.inPortYes') : t('info.inPortNo')),
      row(t('info.position'), pos),
      row(t('info.firstSeen'), formatTime(ship.first_seen_at)),
      row(t('info.lastSeen'), formatTime(ship.last_seen_at)),
    ].join('');

    const factors = (risk.factors || [])
      .map((f) => `<li><strong>+${f.points}</strong> ${escHtml(f.label)}</li>`)
      .join('') || `<li>${escHtml(t('risk.noAnomalies'))}</li>`;

    const events = eventsData?.events || [];
    const eventsRows = events.length
      ? events
          .map(
            (e) => `<tr>
              <td>${e.event_type === 'arrived' ? t('event.arrived') : t('event.departed')}</td>
              <td>${escHtml(e.area_name || e.area) || '—'}</td>
              <td>${escHtml(formatTime(e.ts))}</td>
              <td>${escHtml(e.destination) || '—'}</td>
              <td>${e.draught != null ? e.draught.toFixed(1) + ' m' : '—'}</td>
            </tr>`
          )
          .join('')
      : `<tr><td colspan="5">${escHtml(t('empty.eventsShip'))}</td></tr>`;

    const history = historyData?.history || [];
    const histNote = history.length >= 2
      ? `${escHtml(formatTime(history[0].ts))} → ${escHtml(formatTime(history[history.length - 1].ts))}: ${history[0].score} → ${history[history.length - 1].score}/100`
      : t('detail.riskHistoryEmpty');

    const name = ship.ship_name || `MMSI ${mmsi}`;
    const html = `<!DOCTYPE html><html lang="${getLang()}"><head><meta charset="utf-8">
      <title>${t('report.title', { ship: escHtml(name) })}</title>
      <style>
        * { box-sizing: border-box; }
        body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #1a1a1a; margin: 32px; }
        h1 { font-size: 20px; margin: 0 0 2px; }
        .sub { color: #666; font-size: 12px; margin-bottom: 18px; }
        h2 { font-size: 14px; border-bottom: 2px solid #ddd; padding-bottom: 4px; margin: 22px 0 10px; }
        table { width: 100%; border-collapse: collapse; font-size: 12px; }
        th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid #eee; vertical-align: top; }
        table.info th { width: 38%; color: #555; font-weight: 600; }
        .risk-banner { display: inline-block; padding: 8px 14px; border-radius: 8px; color: #fff; font-weight: 700; font-size: 15px; background: ${bandColor}; }
        ul.factors { margin: 8px 0 0; padding-left: 18px; font-size: 12px; }
        ul.factors li { margin: 2px 0; }
        .foot { margin-top: 28px; color: #999; font-size: 10px; border-top: 1px solid #eee; padding-top: 8px; }
        @media print { body { margin: 12mm; } }
      </style></head><body>
      <h1>${t('report.title', { ship: escHtml(name) })}</h1>
      <div class="sub">MMSI ${mmsi} · ${t('report.generated', { date: escHtml(formatTime(new Date().toISOString())) })}</div>

      <h2>${t('report.riskSection')}</h2>
      <p><span class="risk-banner">${risk.score != null ? risk.score : '—'}/100 — ${escHtml(bandLabel)}</span></p>
      <ul class="factors">${factors}</ul>
      <p class="sub">${t('detail.riskHistoryTitle')}: ${histNote}</p>

      <h2>${t('report.infoSection')}</h2>
      <table class="info">${infoRows}</table>

      <h2>${t('detail.eventsTitle')}</h2>
      <table>
        <thead><tr><th>${t('events.col.event')}</th><th>${t('events.col.area')}</th><th>${t('events.col.datetime')}</th><th>${t('events.col.dest')}</th><th>${t('events.col.draught')}</th></tr></thead>
        <tbody>${eventsRows}</tbody>
      </table>

      ${ship.notes ? `<h2>${t('detail.notesTitle')}</h2><p style="font-size:12px;white-space:pre-wrap">${escHtml(ship.notes)}</p>` : ''}

      <div class="foot">${t('report.disclaimer')}</div>
      <script>window.onload = function(){ setTimeout(function(){ window.print(); }, 150); };<\/script>
      </body></html>`;

    const win = window.open('', '_blank');
    if (!win) {
      showAlert(t('report.popupBlocked'), '');
      return;
    }
    win.document.write(html);
    win.document.close();
  } catch {
    showAlert(t('report.error'), '');
  } finally {
    if (el.btnReportDetail) {
      el.btnReportDetail.disabled = false;
      if (prev != null) el.btnReportDetail.textContent = prev;
    }
  }
}

// ── Reading modal ────────────────────────────────────────────────────────────
async function openReadingModal(id) {
  try {
    const row = await api(`/api/readings/${id}`);
    let raw = {};
    try {
      raw = JSON.parse(row.raw_json);
    } catch {
      /* keep empty */
    }

    el.modalTitle.textContent = `${row.ship_name || t('detail.unknown')} — ${row.message_type}`;

    const fields = [
      [t('reading.mmsi'),      row.mmsi],
      [t('reading.name'),      row.ship_name],
      [t('reading.msgType'),   row.message_type],
      [t('reading.received'),  formatTime(row.received_at)],
      [t('reading.lat'),       row.latitude?.toFixed(6)],
      [t('reading.lon'),       row.longitude?.toFixed(6)],
      [t('reading.navStatus'), row.navigational_status],
      [t('reading.sog'),       row.sog != null ? row.sog + ' kn' : null],
      [t('reading.cog'),       row.cog != null ? row.cog + '°' : null],
      [t('reading.heading'),   row.true_heading != null ? row.true_heading + '°' : null],
    ];

    const grid = fields
      .map(
        ([label, val]) => `
      <div class="detail-item">
        <label>${label}</label>
        <span>${val == null ? '—' : escHtml(val)}</span>
      </div>
    `
      )
      .join('');

    el.modalBody.innerHTML = `
      <div class="detail-grid">${grid}</div>
      <div class="raw-section">
        <h3>${t('detail.rawData')}</h3>
        <pre>${escHtml(JSON.stringify(raw, null, 2))}</pre>
      </div>
    `;
    el.modalOverlay.classList.remove('hidden');
  } catch {
    // Most likely cause: the reading rolled off the shared per-message-type cap
    // (MAX_READINGS_PER_TYPE, default 10k across ALL ships) between rendering
    // the row and clicking it — a busy area can prune it within minutes. Not
    // silent anymore: the old behaviour left the click looking like it did
    // nothing at all.
    showAlert(t('reading.expired'), '');
  }
}
