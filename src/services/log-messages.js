'use strict';

// Server-side i18n for the operational log.
//
// Every log message is referenced by a stable id and rendered here in the
// current UI language (state.uiLang, mirrored from the browser). The frontend
// log viewer just displays the rendered `msg`, so nothing has to be translated
// client-side. Each entry is a { it, en } pair; values may be plain strings or
// functions of a params object. render() falls back to Italian, then the id.

const { state } = require('../config');

// Convenience for on/off style messages so call sites pass a single boolean.
const onOff = (it, en) => ({
  it: (p) => (p.on ? it[0] : it[1]),
  en: (p) => (p.on ? en[0] : en[1]),
});

const MESSAGES = {
  // ── Server / restore / maintenance ──
  'server.started': { it: (p) => `Server avviato su ${p.url}`, en: (p) => `Server started at ${p.url}` },
  'restore.deploy_restored': {
    it: (p) => `Database assente → ripristinato il backup ${p.filename}`,
    en: (p) => `Database missing → restored backup ${p.filename}`,
  },
  'restore.deploy_empty': {
    it: 'ATTENZIONE: database assente e nessun backup disponibile, avvio con database VUOTO',
    en: 'WARNING: database missing and no backup available, starting with an EMPTY database',
  },
  'restore.deploy_failed': {
    it: (p) => `Auto-ripristino fallito: ${p.error}`,
    en: (p) => `Auto-restore failed: ${p.error}`,
  },
  'restore.db_from_upload': { it: 'Database ripristinato da file caricato', en: 'Database restored from uploaded file' },
  'restore.db_failed': { it: (p) => `Ripristino database fallito: ${p.error}`, en: (p) => `Database restore failed: ${p.error}` },
  'db.maint_initial_done': { it: 'Compattazione iniziale del database completata', en: 'Initial database compaction completed' },
  'db.maint_initial_failed': { it: (p) => `Compattazione iniziale fallita: ${p.error}`, en: (p) => `Initial compaction failed: ${p.error}` },
  'db.maint_periodic_failed': { it: (p) => `Compattazione periodica fallita: ${p.error}`, en: (p) => `Periodic compaction failed: ${p.error}` },
  'db.orphans_pruned': { it: (p) => `Righe orfane rimosse: ${p.total}`, en: (p) => `Orphan rows removed: ${p.total}` },
  'db.orphans_failed': { it: (p) => `Pulizia righe orfane fallita: ${p.error}`, en: (p) => `Orphan cleanup failed: ${p.error}` },

  // ── AIS stream ──
  'ais.areas_reconciled': {
    it: (p) => `Aree riconciliate per coordinate: ${p.count} righe corrette`,
    en: (p) => `Areas reconciled by coordinates: ${p.count} rows fixed`,
  },
  'ais.stream_start_manual': { it: 'Avvio stream richiesto manualmente', en: 'Stream start requested manually' },
  'ais.stream_stop_manual': { it: 'Arresto stream richiesto manualmente', en: 'Stream stop requested manually' },
  'ais.stream_connected': { it: 'Stream connesso', en: 'Stream connected' },
  'ais.area_limit': {
    it: (p) => `Limite di superficie del token AIS superato (${p.max} gradi²): aree senza AIS: ${p.areas}`,
    en: (p) => `AIS token area limit exceeded (${p.max} sq°): areas without AIS: ${p.areas}`,
  },
  'ais.static_failed': {
    it: (p) => `Recupero dati statici navi (tipo, IMO, destinazione) non riuscito: ${p.error}`,
    en: (p) => `Ship static data (type, IMO, destination) refresh failed: ${p.error}`,
  },
  'ais.follow_limit': {
    it: (p) => `Limite di ${p.max} navi seguite del token AIS superato: ${p.dropped} escluse dallo stream`,
    en: (p) => `AIS token limit of ${p.max} followed ships exceeded: ${p.dropped} left out of the stream`,
  },
  'ais.api_error': { it: 'Errore API Open Waters AIS', en: 'Open Waters AIS API error' },
  'ais.parse_error': { it: 'Errore di parsing messaggio', en: 'Message parse error' },
  'ais.conn_closed_reconnect': {
    it: (p) => `Connessione chiusa (code ${p.code}) — riconnessione in ${p.delaySec ?? 5}s`,
    en: (p) => `Connection closed (code ${p.code}) — reconnecting in ${p.delaySec ?? 5}s`,
  },
  'ais.conn_closed': { it: (p) => `Connessione chiusa (code ${p.code})`, en: (p) => `Connection closed (code ${p.code})` },
  'ais.ws_error': { it: 'Errore WebSocket', en: 'WebSocket error' },
  'ais.stream_stopped': { it: 'Stream fermato', en: 'Stream stopped' },
  'ais.streams_resumed': {
    it: (p) => `Monitoraggi ripristinati: ${p.count} ${p.count === 1 ? 'area' : 'aree'}`,
    en: (p) => `Monitorings resumed: ${p.count} ${p.count === 1 ? 'area' : 'areas'}`,
  },
  'ais.outage_detected': {
    it: (p) =>
      `Possibile disservizio Open Waters AIS: nessun segnale da ${p.min} min, lo stato Open Waters riporta «${p.state}»`,
    en: (p) =>
      `Possible Open Waters AIS outage: no signal for ${p.min} min, Open Waters status reports “${p.state}”`,
  },
  'ais.outage_cleared': {
    it: 'Disservizio Open Waters AIS rientrato: segnali nuovamente ricevuti',
    en: 'Open Waters AIS outage cleared: signals received again',
  },
  'ais.outage_check_failed': {
    it: (p) => `Controllo stato Open Waters AIS non riuscito: ${p.error}`,
    en: (p) => `Open Waters AIS status check failed: ${p.error}`,
  },

  // ── Sanctions ──
  'sanctions.loaded_disk': { it: 'Liste sanzioni caricate da disco', en: 'Sanctions lists loaded from disk' },
  'sanctions.initial_failed': { it: (p) => `Aggiornamento iniziale fallito: ${p.error}`, en: (p) => `Initial update failed: ${p.error}` },
  'sanctions.daily_started': { it: 'Aggiornamento giornaliero liste sanzioni avviato', en: 'Daily sanctions lists update started' },
  'sanctions.daily_failed': { it: (p) => `Aggiornamento giornaliero fallito: ${p.error}`, en: (p) => `Daily update failed: ${p.error}` },
  'sanctions.manual_started': { it: 'Aggiornamento manuale liste sanzioni avviato', en: 'Manual sanctions lists update started' },
  'sanctions.list_updated': { it: (p) => `Lista ${p.list} aggiornata`, en: (p) => `${p.list} list updated` },
  'sanctions.list_failed': { it: (p) => `Aggiornamento lista ${p.list} fallito: ${p.error}`, en: (p) => `${p.list} list update failed: ${p.error}` },

  // ── Port State Control ──
  'psc.initial_failed': { it: (p) => `Aggiornamento iniziale fallito: ${p.error}`, en: (p) => `Initial update failed: ${p.error}` },
  'psc.daily_started': { it: 'Aggiornamento giornaliero liste PSC avviato', en: 'Daily PSC lists update started' },
  'psc.daily_failed': { it: (p) => `Aggiornamento giornaliero fallito: ${p.error}`, en: (p) => `Daily update failed: ${p.error}` },
  'psc.manual_started': { it: 'Aggiornamento manuale liste PSC avviato', en: 'Manual PSC lists update started' },
  'psc.banned_updated': { it: 'Lista navi bandite aggiornata', en: 'Banned ships list updated' },
  'psc.banned_failed': { it: (p) => `Aggiornamento lista navi bandite fallito: ${p.error}`, en: (p) => `Banned ships list update failed: ${p.error}` },

  // ── Berths ──
  'berths.backfill_done': { it: 'Backfill iniziale banchine completato', en: 'Initial berth backfill completed' },
  'berths.backfill_failed': { it: (p) => `Backfill banchine fallito: ${p.error}`, en: (p) => `Berth backfill failed: ${p.error}` },
  'berths.recompute_periodic_failed': { it: (p) => `Ricalcolo periodico fallito: ${p.error}`, en: (p) => `Periodic recompute failed: ${p.error}` },
  'berths.recompute_failed': { it: (p) => `Ricalcolo fallito per ${p.area}: ${p.error}`, en: (p) => `Recompute failed for ${p.area}: ${p.error}` },
  'berths.recompute_incremental': {
    it: 'Ricalcolo incrementale banchine per arrivi/partenze',
    en: 'Incremental berth recompute for arrivals/departures',
  },
  'berths.recompute_incremental_failed': {
    it: (p) => `Ricalcolo incrementale fallito per ${p.area}: ${p.error}`,
    en: (p) => `Incremental recompute failed for ${p.area}: ${p.error}`,
  },
  // ── Ship-to-ship proximity (rendezvous) ──
  'proximity.detected': {
    it: (p) => `Rendezvous rilevato in ${p.area}: ${p.a} ↔ ${p.b} (${p.dist} m, ${p.min} min)`,
    en: (p) => `Rendezvous detected in ${p.area}: ${p.a} ↔ ${p.b} (${p.dist} m, ${p.min} min)`,
  },
  'proximity.scan_failed': {
    it: (p) => `Scansione rendezvous fallita per ${p.area}: ${p.error}`,
    en: (p) => `Rendezvous scan failed for ${p.area}: ${p.error}`,
  },
  'proximity.disabled': {
    it: 'Rilevamento rendezvous disattivato (PROXIMITY_SCAN_MIN = 0)',
    en: 'Rendezvous detection disabled (PROXIMITY_SCAN_MIN = 0)',
  },

  // ── Outbound webhooks ──
  'webhook.bad_status': {
    it: (p) => `Webhook ${p.url}: risposta ${p.status}`,
    en: (p) => `Webhook ${p.url}: response ${p.status}`,
  },
  'webhook.failed': {
    it: (p) => `Webhook ${p.url} fallito: ${p.error}`,
    en: (p) => `Webhook ${p.url} failed: ${p.error}`,
  },

  'berths.recompute_manual': { it: 'Ricalcolo banchine richiesto manualmente', en: 'Berth recompute requested manually' },
  'berths.recompute_manual_all': {
    it: 'Ricalcolo banchine richiesto manualmente (tutte le aree)',
    en: 'Berth recompute requested manually (all areas)',
  },
  'berths.created': {
    it: (p) => `Banchina creata manualmente${p.name ? `: ${p.name}` : ''}`,
    en: (p) => `Berth created manually${p.name ? `: ${p.name}` : ''}`,
  },
  'berths.modified': {
    it: (p) => `Banchina modificata${p.name ? `: ${p.name}` : ''}`,
    en: (p) => `Berth modified${p.name ? `: ${p.name}` : ''}`,
  },
  'berths.merged': { it: (p) => `${p.count} banchine unite in una`, en: (p) => `${p.count} berths merged into one` },
  'berths.deleted': {
    it: (p) => `Banchina eliminata${p.name ? `: ${p.name}` : ''}`,
    en: (p) => `Berth deleted${p.name ? `: ${p.name}` : ''}`,
  },

  // ── Port events ──
  'port.arrivals': { it: (p) => `${p.count} arrivi: ${p.list}`, en: (p) => `${p.count} arrivals: ${p.list}` },
  'port.departures': { it: (p) => `${p.count} partenze: ${p.list}`, en: (p) => `${p.count} departures: ${p.list}` },
  'port.high_risk': { it: (p) => `Nave ad alto rischio in arrivo: ${p.name}`, en: (p) => `High-risk vessel arriving: ${p.name}` },
  'port.area_change': { it: (p) => `Nave spostata tra aree: ${p.name}`, en: (p) => `Vessel moved between areas: ${p.name}` },
  'port.area_change_overlap': {
    it: (p) => `Cambio area non notificato: ${p.from} e ${p.to} si sovrappongono, ${p.name} non ha cambiato luogo`,
    en: (p) => `Area change not notified: ${p.from} and ${p.to} overlap, ${p.name} did not change location`,
  },
  'port.area_change_stale': {
    it: (p) => `Cambio area non notificato: ${p.name} ha sostato in ${p.from} ${p.days} giorni fa, troppo per un tragitto diretto (max ${p.max})`,
    en: (p) => `Area change not notified: ${p.name} called at ${p.from} ${p.days} days ago, too long for a direct passage (max ${p.max})`,
  },
  'port.area_change_transit': {
    it: (p) => `Cambio area non notificato: ${p.name} ha solo attraversato ${p.from}, senza sostare`,
    en: (p) => `Area change not notified: ${p.name} only crossed ${p.from} without calling`,
  },

  // ── Telegram bot ──
  'telegram.disabled': { it: 'Bot Telegram disabilitato: TELEGRAM_BOT_TOKEN non impostato', en: 'Telegram bot disabled: TELEGRAM_BOT_TOKEN not set' },
  'telegram.started': { it: (p) => `Bot Telegram avviato (@${p.username}), polling attivo`, en: (p) => `Telegram bot started (@${p.username}), polling active` },
  'telegram.getme_failed': { it: (p) => `Bot Telegram: getMe fallito: ${p.error}`, en: (p) => `Telegram bot: getMe failed: ${p.error}` },
  'telegram.send_failed': { it: (p) => `Invio messaggio Telegram fallito: ${p.error}`, en: (p) => `Telegram message send failed: ${p.error}` },
  'telegram.update_failed': { it: (p) => `Gestione update Telegram fallita: ${p.error}`, en: (p) => `Telegram update handling failed: ${p.error}` },
  'telegram.linked': { it: (p) => `Account Telegram collegato all'utente ${p.user}`, en: (p) => `Telegram account linked to user ${p.user}` },
  'telegram.unlinked': { it: (p) => `Account Telegram scollegato dall'utente ${p.user}`, en: (p) => `Telegram account unlinked from user ${p.user}` },

  // ── Areas ──
  'areas.imported': { it: 'Aree importate', en: 'Areas imported' },
  'areas.autostart_failed': {
    it: (p) => `Avvio automatico stream fallito per ${p.key}: ${p.error}`,
    en: (p) => `Automatic stream start failed for ${p.key}: ${p.error}`,
  },
  'areas.added': { it: (p) => `Area aggiunta: ${p.name}`, en: (p) => `Area added: ${p.name}` },
  'areas.deleted': {
    it: (p) => `Area eliminata con tutto lo storico: ${p.name}`,
    en: (p) => `Area deleted with all its history: ${p.name}`,
  },

  // ── Backup / bundle ──
  'backup.auto_initial': { it: 'Auto-backup iniziale creato', en: 'Initial auto-backup created' },
  'backup.auto_initial_failed': { it: (p) => `Auto-backup iniziale fallito: ${p.error}`, en: (p) => `Initial auto-backup failed: ${p.error}` },
  'backup.auto_created': { it: 'Auto-backup creato', en: 'Auto-backup created' },
  'backup.auto_failed': { it: (p) => `Auto-backup fallito: ${p.error}`, en: (p) => `Auto-backup failed: ${p.error}` },
  'backup.manual_saved': { it: 'Backup manuale salvato', en: 'Manual backup saved' },
  'bundle.imported': {
    it: 'Backup completo importato (DB + aree + impostazioni)',
    en: 'Full backup imported (DB + areas + settings)',
  },
  'bundle.import_failed': { it: (p) => `Importazione backup completo fallita: ${p.error}`, en: (p) => `Full backup import failed: ${p.error}` },

  // ── App config ──
  'config.param_changed': {
    it: (p) => `Parametro ${p.key} = ${p.value} (era ${p.old})`,
    en: (p) => `Parameter ${p.key} = ${p.value} (was ${p.old})`,
  },
  'config.restart_required': {
    it: (p) => `${p.count} parametri modificati — riavvio richiesto`,
    en: (p) => `${p.count} parameters changed — restart required`,
  },

  // ── Ship manual changes ──
  'ship.flag': onOff(['Nave segnalata manualmente', 'Nave desegnalata manualmente'], ['Ship flagged manually', 'Ship unflagged manually']),
  'ship.military': onOff(['Nave marcata come militare', 'Nave marcata come non militare'], ['Ship marked as military', 'Ship marked as non-military']),
  'ship.seen': onOff(['Nave marcata come vista', 'Nave marcata come non vista'], ['Ship marked as seen', 'Ship marked as not seen']),
  'ship.follow': onOff(['Nave seguita', 'Nave non più seguita'], ['Ship followed', 'Ship unfollowed']),
  'ship.notif_muted': onOff(['Notifiche nave silenziate', 'Notifiche nave riattivate'], ['Ship notifications muted', 'Ship notifications unmuted']),
  'ship.notes': onOff(['Note nave aggiornate', 'Note nave cancellate'], ['Ship notes updated', 'Ship notes cleared']),
  'ship.charge': onOff(['Nave presa in carico', 'Presa in carico rimossa'], ['Ship taken in charge', 'Charge removed']),

  // ── Scraping (VF / MT / Equasis / backfill) ──
  'scrape.requested': { it: (p) => `${p.source} richiesto per ${p.name}`, en: (p) => `${p.source} requested for ${p.name}` },
  'scrape.ok': { it: (p) => `${p.source} ok per ${p.name}`, en: (p) => `${p.source} ok for ${p.name}` },
  'scrape.source_paused': {
    it: (p) => `${p.source} sospesa per ${p.hours} h: ${p.failed} richieste fallite sulle ultime ${p.size}`,
    en: (p) => `${p.source} paused for ${p.hours} h: ${p.failed} of the last ${p.size} requests failed`,
  },
  'areas.admin_stopped': {
    it: (p) => `Monitoraggio dell'area "${p.name}" fermato dall'amministratore`,
    en: (p) => `Monitoring of area "${p.name}" stopped by the administrator`,
  },
  'areas.admin_deleted': {
    it: (p) => `Area "${p.name}" eliminata con tutto lo storico dall'amministratore (utenti coinvolti: ${p.owners})`,
    en: (p) => `Area "${p.name}" deleted with all its history by the administrator (users affected: ${p.owners})`,
  },
  'areas.admin_started': {
    it: (p) => `Monitoraggio dell'area "${p.name}" riavviato dall'amministratore`,
    en: (p) => `Monitoring of area "${p.name}" restarted by the administrator`,
  },
  'scrape.failed': { it: (p) => `${p.source} fallito per ${p.name}: ${p.error}`, en: (p) => `${p.source} failed for ${p.name}: ${p.error}` },
  'scrape.backfill_started': { it: (p) => `Backfill ${p.source} avviato`, en: (p) => `${p.source} backfill started` },
  'gfw.not_found': {
    it: (p) => `Nave non presente in Global Fishing Watch: ${p.name}`,
    en: (p) => `Vessel not found in Global Fishing Watch: ${p.name}`,
  },

  // ── Settings toggles ──
  'settings.notifications': onOff(['Notifiche attivate', 'Notifiche disattivate'], ['Notifications enabled', 'Notifications disabled']),
  'settings.import_vf': onOff(['Import VesselFinder attivato', 'Import VesselFinder disattivato'], ['VesselFinder import enabled', 'VesselFinder import disabled']),
  'settings.import_mt': onOff(['Import MarineTraffic attivato', 'Import MarineTraffic disattivato'], ['MarineTraffic import enabled', 'MarineTraffic import disabled']),
  'settings.import_sf': onOff(['Import ShipFinder attivato', 'Import ShipFinder disattivato'], ['ShipFinder import enabled', 'ShipFinder import disabled']),
  'settings.import_mst': onOff(['Import MyShipTracking attivato', 'Import MyShipTracking disattivato'], ['MyShipTracking import enabled', 'MyShipTracking import disabled']),
  'settings.import_sanctions': onOff(['Screening sanzioni attivato', 'Screening sanzioni disattivato'], ['Sanctions screening enabled', 'Sanctions screening disabled']),
  'settings.import_psc': onOff(['Screening Port State Control attivato', 'Screening Port State Control disattivato'], ['Port State Control screening enabled', 'Port State Control screening disabled']),
  'settings.import_gfw': onOff(['Import Global Fishing Watch attivato', 'Import Global Fishing Watch disattivato'], ['Global Fishing Watch import enabled', 'Global Fishing Watch import disabled']),
  'settings.exclude_tankers': onOff(['Esclusione tanker dal punteggio attivata', 'Esclusione tanker dal punteggio disattivata'], ['Tankers excluded from score enabled', 'Tankers excluded from score disabled']),
  'settings.cargo_weights': { it: () => 'Pesi rischio per tipo di carico aggiornati', en: () => 'Per-cargo-type risk weights updated' },
  'settings.cargo_preset_applied': { it: (p) => `Classe di pesi applicata: ${p.name}`, en: (p) => `Weight preset applied: ${p.name}` },
  'settings.cargo_preset_saved': { it: (p) => `Classe di pesi salvata: ${p.name}`, en: (p) => `Weight preset saved: ${p.name}` },
  'settings.risk_weights': { it: () => 'Pesi dei segnali di rischio aggiornati', en: () => 'Risk-signal weights updated' },
  'settings.risk_preset_applied': { it: (p) => `Profilo di rischio applicato: ${p.name}`, en: (p) => `Risk profile applied: ${p.name}` },
  'settings.risk_preset_saved': { it: (p) => `Profilo di rischio salvato: ${p.name}`, en: (p) => `Risk profile saved: ${p.name}` },
  'settings.check_spoofing': onOff(['Controllo salto di posizione attivato', 'Controllo salto di posizione disattivato'], ['Position-jump check enabled', 'Position-jump check disabled']),
  'settings.check_dark': onOff(['Controllo blackout AIS attivato', 'Controllo blackout AIS disattivato'], ['AIS-blackout check enabled', 'AIS-blackout check disabled']),
  'settings.view_changed': { it: (p) => `Vista cambiata a: ${p.name}`, en: (p) => `View changed to: ${p.name}` },

  // ── Data / notifications / log ──
  'data.area_cleared': { it: "Dati cancellati per l'area", en: 'Data cleared for the area' },
  'notif.deleted': { it: 'Notifica eliminata', en: 'Notification deleted' },
  'notif.all_deleted': { it: 'Tutte le notifiche eliminate', en: 'All notifications deleted' },
  'log.cleared': { it: 'Log applicazione cancellato', en: 'Application log cleared' },
  'log.toggled': onOff(['Logging applicazione attivato', 'Logging applicazione disattivato'], ['Application logging enabled', 'Application logging disabled']),
};

/** Render message `id` in the current UI language. Unknown id → the id itself. */
function render(id, params = {}) {
  const m = MESSAGES[id];
  if (!m) return id;
  const lang = state.uiLang === 'en' ? 'en' : 'it';
  const v = m[lang] !== undefined ? m[lang] : m.it;
  return typeof v === 'function' ? v(params) : v;
}

module.exports = { render };
