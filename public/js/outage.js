// AIS service-outage banner.
//
// The server (services/ais-uptime.js) sets `outage` on the /api/stream/status
// payload that updateStatus() polls. We show a slim, dismissible banner only
// when an outage is asserted AND the user is on a monitoring page — never on
// Settings/Aree. Three independent triggers, in priority order (only the
// highest-priority active one is shown):
//   - `serviceDown` — the area/monitoring stream is silent AND an external
//     Open Waters' status endpoint confirms a real outage.
//   - `fallbackMode` — at least one area is silently scraping ShipFinder/MST
//     instead of AIS (services/fallback-mode.js).
//   - `streamIssues` — the follow and/or heatmap stream has been stuck failing
//     to reconnect for a while (see services/ais-uptime.js — message silence is
//     normal for those two, so they use a different, unambiguous signal).
// Dismissal is keyed to the current issue's identity (`since` for serviceDown,
// the sorted stream list for streamIssues), so a new/different issue re-shows
// the banner even after the user closed a previous one — in memory only, so
// it resets on reload. The `fallback` kind is special-cased for admins: its
// dismissal survives reload (localStorage, keyed to fallbackMode.since) and
// is replaced by a persistent header badge (#fallback-info-badge) that
// reopens the same text as a modal — see applyOutageBanner().

import { el } from './dom.js';
import { S } from './store.js';
import { t } from './i18n.js';
import { formatTime } from './helpers.js';
import { closeFallbackScrapeLogIfOpen } from './fallback-scrape-log.js';

const MONITORING_VIEWS = new Set(['active', 'past', 'traffico', 'followed', 'detail']);
const STREAM_LABEL_KEY = { monitoring: 'health.streamMonitoring', follow: 'sidebar.followed', heatmap: 'settings.group.heatmap' };
const FALLBACK_DISMISS_KEY = 'tp_fallback_dismissed_since';
let dismissedKey = null;

/** Store the latest outage verdict from the server and refresh the banner. */
export function setOutage(outage) {
  S.outage = outage || null;
  applyOutageBanner();
}

/** Which issue the banner would show, matching the priority order above. */
function currentIssue(o) {
  const streamIssues = o?.streamIssues || [];
  if (o?.serviceDown) return { kind: 'serviceDown', key: o.since };
  if (o?.fallbackMode?.active) return { kind: 'fallback', key: `fallback:${o.fallbackMode.since}` };
  if (streamIssues.length) return { kind: 'streams', key: `streams:${streamIssues.join(',')}` };
  return null;
}

function fallbackDismissedSince() {
  try {
    return localStorage.getItem(FALLBACK_DISMISS_KEY);
  } catch {
    return null;
  }
}

function setFallbackDismissedSince(since) {
  try {
    localStorage.setItem(FALLBACK_DISMISS_KEY, String(since));
  } catch {
    /* storage unavailable (private mode, quota) — falls back to reappearing on reload */
  }
}

// Admin-only hint pointing at the "Modalità fallback" panel (Settings →
// Diagnostica AIS) — not a link (shown on monitoring pages, not Settings),
// just enough to prompt an admin who logs in/reloads mid-outage to go check
// scope/circuit-breaker state.
function fallbackText() {
  let text = t('outage.fallbackStillActive');
  if (S.isAdmin) text += ' ' + t('outage.fallbackAdminCta');
  return text;
}

/** Show/hide the banner from the current outage state + active view. Fallback
 *  mode (services/fallback-mode.js) can stay active a little after serviceDown
 *  clears (exit-grace hysteresis) — the banner keeps showing through that
 *  window instead of disappearing while scraping is still running. */
export function applyOutageBanner() {
  const banner = el.outageBanner;
  if (!banner) return;
  const o = S.outage;
  const fb = o?.fallbackMode;
  el.btnFallbackNav?.classList.toggle('hidden', !(fb?.active && S.isAdmin));
  const showScrapeLog = !!(fb?.active && S.isAdmin);
  el.btnFallbackScrapeOverlay?.classList.toggle('hidden', !showScrapeLog);
  if (!showScrapeLog) closeFallbackScrapeLogIfOpen();

  const issue = currentIssue(o);
  const isFallbackAdmin = issue?.kind === 'fallback' && S.isAdmin;
  const fbBadgeShown = isFallbackAdmin && fallbackDismissedSince() === String(fb.since);
  el.fallbackInfoBadge?.classList.toggle('hidden', !fbBadgeShown);

  const dismissed = isFallbackAdmin ? fbBadgeShown : dismissedKey === issue?.key;
  const show = !!issue && MONITORING_VIEWS.has(S.view) && !dismissed;
  if (!show) {
    banner.classList.add('hidden');
    return;
  }
  let text;
  if (issue.kind === 'serviceDown') {
    const when = o.checkedAt ? formatTime(o.checkedAt) : '—';
    text = t('outage.banner', { state: o.monitorState || '—', time: when });
  } else if (issue.kind === 'fallback') {
    text = fallbackText();
  } else {
    const names = o.streamIssues.map((k) => t(STREAM_LABEL_KEY[k] || k)).join(', ');
    text = t('outage.streamBanner', { stream: names });
  }
  el.outageBannerText.textContent = text;
  banner.classList.remove('hidden');
}

/** Wire the dismiss button and the fallback info badge. Call once at startup. */
export function initOutageBanner() {
  el.outageBannerClose?.addEventListener('click', () => {
    const issue = currentIssue(S.outage);
    if (issue?.kind === 'fallback' && S.isAdmin) {
      setFallbackDismissedSince(S.outage.fallbackMode.since);
    } else {
      dismissedKey = issue?.key ?? null;
    }
    applyOutageBanner();
  });
  el.fallbackInfoBadge?.addEventListener('click', () => {
    if (!el.modalOverlay || !el.modalTitle || !el.modalBody) return;
    el.modalTitle.textContent = t('outage.fallbackBadgeTitle');
    el.modalBody.innerHTML = `<p>${fallbackText()}</p>`;
    el.modalOverlay.classList.remove('hidden');
  });
}
