# Administrator Manual — Tracker Porti

> 🇮🇹 Manuale in italiano: [manuale_admin.md](manuale_admin.md) · [index.html](index.html)

Guide to the functions reserved for Tracker Porti **administrators**: user and group management, coverage-map controls, risk model, system logs, and editing configuration files.

> This manual **complements** the [User manual](../manuale/index.en.html), which covers day-to-day use of the app. Here you'll find **only** what is reserved for administrators. For common features (monitoring, followed ships, ship detail, notifications, export…) refer to the user manual.

---

## Administrator role

![Administration page: user table with role, status, group, areas, and available actions.](images/30-admin-utenti.png)

Administrators see the **Admin** link at the top right, which opens the **administration page** (`/admin`). An administrator can:

- **approve** pending new registrations;
- **enable or disable** an account;
- **change a user's role** (regular user ↔ administrator ↔ tester);
- **reset a user's password** — generates a **one-time link** (valid 24 hours) to hand to them;
- **delete** a user;
- **create and manage user groups** (see below);
- **impersonate** a user — view their areas, monitoring, and followed ships in **read-only** mode, with a prominent banner and one-click exit;
- consult the **logs** (activity log and API log), shared and visible only to administrators.

### Actions on a user row

Each table row shows **at most one highlighted button** — the one that row is waiting for: **Approve** for a pending registration, **Re-enable** for a disabled account. Everything else lives in the **···** menu at the end of the row, always in the same order:

1. **status** — Approve / Approve as tester / Disable / Re-enable;
2. **role** — Make administrator, Revoke administrator, or **Promote to user** (for a tester account);
3. **utilities** — Reset password, Impersonate;
4. **destructive action** — Delete user (in red, with confirmation).

#### From tester to regular user

The **tester** role is only assigned at approval time, with **Approve as tester**: it is an account with reduced limits (number and size of areas, number of followed ships) meant for trials.

When you want to lift those limits, open the **···** menu on the user's row and choose **Promote to user**: the account becomes a regular user, with no tester limits, keeping the areas, followed ships and settings already configured. The move can only be reversed through a new approval, so the tester role cannot be re-assigned to an account that has been promoted.

Settings managed by administrators (data sources, sanctions/PSC screening, risk-score weights) are **global** for all users. In the Settings interface, the tabs and toggles reserved for administrators are **hidden** from regular users (and protected server-side regardless).

---

## User groups

![Administration page: User groups section with the creation form and the list of existing groups.](images/30b-admin-gruppi.png)

An administrator can put several users into a **group**. When a user is part of a group, they **share with the other members** (as a **union** of what each one had):

- monitoring **areas**;
- **followed ships**, **flagged ships** ★, and **muted ships** 🔕;
- **notification preferences** (app and Telegram) and **map display**, plus the **default area**.

In practice: if one member adds an area, follows a ship, or enables a notification, **the other members get it** on their next visit — and vice versa (write-through sync). What stays **personal** to each user: the **Telegram link** (their own chat) and the interface **language**.

**Management (from the Admin page):** a group has a **name**, a **description**, and **at least 2 members**. On creation you choose the **template user** whose settings the group starts from. You can **add/remove** members or **dissolve** the group.

> A removal that would leave **only 1 member** is blocked: in that case, **dissolve** the group instead. If an administrator removes a user from a group, that user **keeps** everything that was shared up to that point (areas, ships, settings): they simply stop syncing with the others.

**Group activity log:** every write-through share is also recorded (who, when, what) — members review it themselves in the [Group activity](../manuale/index.en.html#group-activity) section (visible to anyone in a group, no admin action needed). Rows older than `GROUP_ACTIVITY_LOG_RETENTION_DAYS` days (default 90, in `app.config.properties`) are deleted automatically.

---

## Coverage map — administrator controls

![World coverage map: grid colored by AIS message density.](images/18_mappa_zone_coperte.png)

The [Coverage map](../manuale/index.en.html#coverage-map) is visible read-only to all users (and even without login at `/heatmap`). Only **administrators** can additionally:

- **start** and **stop** data collection (**Start/Stop collection** buttons);
- see **real-time connection statistics** (bandwidth used, messages per second, populated cells…);
- **Refresh map** and **Clear data** (empties the collected grid).

**How collection works:** once started, it runs **in the background** on the server — even if no one has the page open — until an administrator stops it. It resumes on its own after a server restart. As a safety measure, it **automatically shuts off** if no user has been active for **10 minutes**.

> **Warning:** collection is **off by default** and the start button cannot be used. It requires the Open Waters **World plan** (the free personal token refuses a worldwide subscription) and `HEATMAP_ENABLED=true` in `app.config.properties`, followed by a restart. While active, the app **downloads data from the whole world** continuously. With collection off, the map shows previously collected data.

---

## Other users' areas

On the **🗺 Areas** screen, below the list of your own areas, administrators find the **Other users' areas** section, largest first. For each one you see who uses it, its size, how many ships it contains and whether monitoring is active. The **total monitored size** against the allowed maximum is shown at the top: all areas of all users share the same limit and the same server, so a single very large area can slow everyone down.

Use **Stop** and **Start** to suspend or resume the monitoring of an area. Stopping it also stops it for its users, but the history is kept. With 🗑 you can also **delete it with its whole history** for all its users: it asks twice, and every ship whose last position was there goes with it, even if it had also called at other areas. If you only want to lighten the server, stopping it is enough. Editing stays with the owners.

The **API load** column, visible only to you and also present in your own areas list, shows how much of the AIS messages received since the server last started belongs to each area: the quickest way to tell which ones are the heaviest. Numbers restart from zero at every restart, and with areas nested inside each other the traffic goes to the smaller one.

---

## Port discovery (per area)

The system figures out on its own, in the background, which real ports fall inside each monitored area. It's not just internal data: **fallback mode** (below) uses it to discover ships AIS has never seen, when an area hasn't had signal for a while — on the **Areas** screen a ⚠ icon next to that area's fallback toggle warns you if its port isn't (yet) resolved on MyShipTracking, meaning that part of the feature isn't active there (repositioning already-known ships still works).

**How ports are identified**: if the area already has berths really observed by AIS, those (grouped by proximity) **are** the ports — no external source is contacted automatically. Otherwise it cross-checks World Port Index, UN/LOCODE and VesselFinder (Global Fishing Watch is a candidate in the code but **isn't reachable today** — its anchorages dataset isn't available via API); a point found by at least two independent sources is considered confirmed, one found by a single source stays "needs review".

**When automatic discovery runs:**

- **When a new area is created.**
- **In the background at server restart**, one time only, for existing areas that don't have discovered ports yet (one area at a time, with a pause between each, so it doesn't slow down startup).

### Ports panel (Areas screen)

![Areas — Ports panel: confirmed/rejected list and compare against external sources, with markers on the map.](images/32-aree-pannello-porti.png)

From the **Areas** screen, the **⚓** button on each row opens a panel dedicated to that area's ports, below the map (not a popup that hides it — the map stays visible with its markers highlighted above the table):

- **Port list** — name, coordinates, status (**Confirmed** green / **Needs review** amber / **Rejected** red) and the sources that found it. Confirming or rejecting decides whether that port is queried to discover ships AIS never reported while the area is in fallback — it doesn't affect repositioning already-known ships, which doesn't depend on ports. The decision is reversible at any time (a rejected port can be confirmed again later).
- **Search ports now** — re-runs the automatic discovery described above (same logic: berths if already observed, otherwise the external cascade). If the area had accumulated duplicate ports from past runs (the same spot saved multiple times under different names), this action cleans them up automatically, replacing them with the current re-clustered set — as long as they haven't already been manually confirmed/rejected.
- **Compare against external sources** — a separate section, always available (even when the area already has observed berths, unlike the automatic discovery above): the **Search external sources now** button queries LOCODE/WPI/Global Fishing Watch/VesselFinder independently and shows results **live** as they arrive (LOCODE/WPI/GFW almost instant, VesselFinder slower due to its anti-ban pacing). Each candidate has a checkbox and an **Add** button; **Add selected** adds them in a batch. An added candidate goes straight to **Confirmed** — the admin's pick already is the review. Candidates don't touch the list above until you explicitly add them.

![Areas — compare against external sources: candidates arriving live with checkboxes, single or batch add.](images/33-aree-porti-candidati.png)

On the Areas screen's map, while the panel is open, already-confirmed ports show as solid circles colored by status; freshly-found external candidates show as **dashed blue** circles, so you can visually compare before deciding whether to add them.

![Areas — map with confirmed ports (solid) and external candidates (dashed blue) side by side.](images/34-aree-porti-mappa.png)

---

## Risk model (signal weights)

Besides the **cargo-type weights** (editable by everyone in Settings), administrators can adjust **how many points each risk signal is worth** (AIS blackout, spoofing/position jump, dwell, draught increase, sanctions, PSC, GFW events, rendezvous, etc.) from **⚙ Settings → "⚖ Risk model" section**.

- A **grid** with one field per signal: change the values and press **💾 Save weights**. **Immediate** effect, no restart needed. **Reset to default** restores factory values.
- Setting a weight to **0** disables that signal.
- You can save full configurations as **risk profiles** (*Risk profile* menu → *Save as…*) and recall them with *Apply* — useful for quickly switching between different setups (e.g. a more aggressive profile, or one tuned for areas with poor AIS coverage).

> **Detection thresholds** and signal **multipliers** are not in the UI: they stay in the [`app.config.properties`](#app.config.properties-operating-parameters) file (`RISK_*` keys).

The Settings **General** tab, "⚖ Risk model" section, also has two toggles **reserved for administrators** (invisible to other users):

- **Exclude tankers** — doesn't assign the "ship type" score to tanker hulls (AIS code 80–89). Useful when monitoring weapons transport, which a tanker can't carry out: it only zeroes that one factor, not the whole score (a tanker can still land in the red band from other signals — sanctions, AIS dark, etc.). It's a **global** value shared by every user, and different from the notifications' ship-type filter (Settings → **Notifications**, personal to each user): that one only decides what reaches you as a notification, without touching the score.
- **Check position jump** / **Check AIS blackout** — include those signals in the score. Disable them in areas with poor AIS coverage, where sparse reports produce false positives (apparent jumps/gaps that aren't real).

---

## System logs

Logs are **shared** and visible **only to administrators**, as tabs in Settings.

### Activity log

![Settings — Activity log: chronological record of the app's operations.](images/24-impostazioni-log.png)

Records the app's significant operations (streams, data fetching, sanctions, backups, errors) in a file with **automatic rotation** (max ~5 MB). On by default (**Activity log** toggle in the General tab, admin). The log can also be viewed from the **🪵 Activity log** overlay in the sidebar and can be **cleared**.

The log also records the **area-change notifications discarded** by the filters (`Area change not notified: …`) with the reason: `overlapping areas`, `only crossed`, `call too old`. That is where to look when a user reports a missing alert they expected — see the `AREA_CHANGE_*` parameters in [`app.config.properties`](#app.config.properties-operating-parameters).

### API log

![Settings — API log: list of /api calls with method, path, and outcome.](images/25-impostazioni-log-api.png)

Lists the application's API calls in real time (method, path, status, time), useful for diagnostics. Sensitive request bodies (login, etc.) are **suppressed**: passwords are never logged.

---

## AIS diagnostics

![Settings — AIS Diagnostics tab: connection status, uptime, frames received, and reconnections.](images/26-impostazioni-diagnostica.png)

The **⚙ Settings → AIS Diagnostics** tab (visible only to administrators) shows the active area's data stream connection status, refreshed every 5s:

- **Connection** — Connected / Disconnected
- **Session uptime** — how long the stream has been active
- **WS frames received** / **Ship messages** / **Message rate**
- **Reconnections** — how many times the connection was restored
- **Last error** — the most recent error, if any

The **AIS outage banner** shown to all users on monitoring pages when an area goes quiet for a long time is described from the user's perspective in the [user manual](../manuale/index.en.html#ais-outage-banner); the external-confirmation mechanism behind it is in the [Credits](#credits) section below.

### Fallback mode (per area, silent)

Fallback mode is **not a single switch for the whole site**: every monitored area has its own, independent of the others. When an area hasn't received a real AIS signal for a while (configurable threshold, `AREA_SILENT_THRESHOLD_MIN` — see [Editing configuration files](#editing-configuration-files)) — or when it's been manually **forced** (below) — the app **adds** scraping for that area on top of the same AIS feed, which keeps being listened to without interruption:

- **relocates** already-known ships via scraping on **ShipFinder** or, when ShipFinder is paused or doesn't know the ship, on **MyShipTracking** (the only two external sources that provide coordinates);
- **discovers** ships AIS never saw at all, by querying the area's port arrivals/departures on MyShipTracking — this only works if the area has a recognized, resolved port (see [Port discovery](#port-discovery-per-area) above; the ⚠ icon on the Areas screen warns you when it's missing).

This covers both temporary AIS outages and **zones with structurally poor or absent AIS coverage** (no nearby receiver): such an area stays "in fallback" continuously, silently, without raising any alarm — that's the intended behavior, not a malfunction.

![Areas — Fallback column: on/off toggle, ⚡ force toggle, and a live status label with port badge.](images/31-aree-fallback-toggle.png)

**Two independent toggles, on the Areas screen, one row per area** (both administrator-only — a regular user manages their own areas but doesn't see either):

- **Main toggle** (**on by default**) — enables/disables fallback scraping for that area entirely. Off: this area never gets scraping, even during a long AIS outage (followed ships passing through it are still tracked as always, regardless of this toggle — they aren't tied to an area). AIS listening itself is **never** affected by this toggle.
- **⚡ "force" toggle** (only shown while the main one is on, **off by default**) — treats the area as silent even while AIS is receiving messages normally. Useful for a spot you know has thin real AIS coverage (few transponder-equipped ships nearby), where the automatic silence threshold would never trigger on its own despite needing scraping. Here too, AIS keeps being listened to exactly as before — scraping is simply added on top, in parallel.

**How to tell if an area is using fallback right now**: in the **Fallback** column on the Areas screen, a live label per row — **🟢 AIS active** or **🔴 In fallback** (with a duration when the silence is genuine, or "(forced)" when the state comes from the ⚡ toggle) — plus an ℹ/⚠ badge if a resolved port is missing for discovering new ships. On the **Ships present** page, the title also shows the area's name and — administrators only — the same "📡 Data from AIS" / "🔀 Data from fallback (scraping)" label. Individual ships show a small badge when their table position comes from ShipFinder/MyShipTracking instead of AIS (the same indicator already used for followed ships).

**Diagnostic panel — ⚙ Settings → AIS Diagnostics** (administrators only):

![Settings → AIS Diagnostics — Fallback mode section: per-area status, circuit breakers, scrape history, requests/hour estimate.](images/35-impostazioni-diagnostica-fallback.png)

- **Per-area status** — a list of every monitored area with, for each, the "AIS active"/"In fallback" label and since when (absent when the state comes from the ⚡ force toggle rather than genuine silence).
- **Real scrape history** — a separate bar chart for **ShipFinder** and **MyShipTracking**, last 48 hours, with stacked green/red bars for succeeded/failed requests and hour labels every 6 hours — hover a bar for the exact breakdown. Aggregated across all areas, not split per area.
- **Requests/hour estimate** — how many requests/hour followed ships plus ships in currently-silent areas add up to right now, against the configured hourly cap. More silent areas at once (by real threshold or by the force toggle) do **not** raise the hourly request cap (`FALLBACK_MAX_REQ_PER_HOUR`) — they only redistribute it over more ships, each then revisited less often.
- **Circuit-breaker status and session problems** — if ShipFinder or MyShipTracking show too many 403/429 errors in a short window (a possible sign of blocking), that source is automatically paused for a while, across all areas at once; here you see whether it's paused and until when, plus a **counter of how many suspected blocks happened this session** per source — it stays visible even after the block resolved itself, instead of disappearing the moment the source recovers.

**Fallback mode log (real-time)**: a dedicated sidebar entry, above "Activity log" — **🔀 Fallback mode log** (administrators only, always available, not just while some area is silent). It opens a floating window (draggable, like Activity log) with a small **line chart** — one for ShipFinder, one for MyShipTracking, with a green/red legend — that updates **in real time** on every actual call, whichever area or ship triggered it: succeeded/failed calls over the last 10 minutes, plus the session's total count per source. Desktop window, like Activity log it isn't designed for small screens.

![The "Fallback mode log" window: a real-time line chart with a succeeded/failed legend.](images/36-log-modalita-fallback-grafico.png)

The **Activity log** (see above) also records every successful reposition (`Fallback: posizione ShipFinder/MyShipTracking per <ship>`), with the **area — and, if identifiable within a few km, the nearest port** — in brackets whenever the ship belongs to an area (not for followed ships, which aren't tied to one).

**Sources paused automatically**: when an external source (VesselFinder, MarineTraffic, ShipFinder, MyShipTracking or Global Fishing Watch) hardly ever answers, the app stops querying it for an hour, then tries again; if it still doesn't answer the pause gets longer, up to 12 hours. You see it in AIS Diagnostics, in the **Scraping last 24h** box, with the ⏸ symbol and the resume time (for Global Fishing Watch only in the Activity log). You can still query it by hand from a ship's detail.

If a source is paused for suspected blocking, you get a dedicated alert — **administrators only** — via in-app notification, Telegram (toggle in Settings → External integrations → Telegram, "suspected ban" entry) and a hint in the AIS-outage banner while logged in as an admin.

**Fallback mode is signalled by an icon, not a banner**: while at least one area is in fallback, a small yellow **ℹ icon** appears next to the app title, visible to every user. Clicking it opens the explanation; administrators also see where to find the per-area detail.

> ℹ️ The **AIS outage banner** (shown to every user, when the whole Open Waters AIS service has a problem) remains a **separate**, unchanged mechanism — see above. Per-area fallback mode raises no notifications of its own: it's designed to stay silent even while continuously active on a poorly-covered area.

---

## Editing configuration files

Some advanced settings aren't in the interface but in text files in the project folder. Open them with a text editor, change the values, and **restart the application** to apply them. Lines starting with `#` (or `//`) are comments and are ignored.

### `local.properties` — keys and secrets

Contains the API key and initial preferences. Format `KEY=value`, one per line. **Must not be shared** (it contains the API key) and is in `.gitignore`. If it doesn't exist, copy it from `local.properties.example`.

| Key | Meaning |
|---|---|
| `OPEN_WATERS_API_KEY` | Open Waters AIS token (required): serves both the **monitoring areas'** and the **followed ships'** streams. Create it for free at openwaters.io/account. Must be written "bare", **with no comments on the same line** |
| `BBOX_PRESET` | Area shown at startup (an area's key, e.g. `bari`) |
| `IMPORT_VF_DATA` / `IMPORT_MT_DATA` | `true`/`false` — enable VesselFinder / MarineTraffic import |
| `IMPORT_SF_DATA` | `true`/`false` — ShipFinder import + position to re-locate lost followed ships |
| `IMPORT_MST_DATA` | `true`/`false` — MyShipTracking import (second, independent backup position source) |
| `IMPORT_SANCTIONS` | `true`/`false` — screening against the OFAC SDN list |
| `IMPORT_SANCTIONS_EXTRA` | `true`/`false` — EU / UK OFSI / UN lists (only with `IMPORT_SANCTIONS`); default `true` |
| `IMPORT_PSC` | `true`/`false` — Port State Control screening (Paris/Tokyo MoU flags + banned ships) |
| `IMPORT_EQUASIS` | `true`/`false` — on-demand Equasis lookup in the ship detail |
| `EQUASIS_USER` / `EQUASIS_PASSWORD` | Equasis account credentials (free registration at equasis.org) |
| `IMPORT_GFW` | `true`/`false` — Global Fishing Watch enrichment; **default `true`** |
| `GLOBAL_FISHING_WATCH_TOKEN` | Global Fishing Watch API (Bearer) token. Data free for non-commercial use only |
| `ADMIN_USERNAME` / `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Default administrator (created at startup if missing). **`ADMIN_PASSWORD` is required**: if it isn't configured and no admin exists yet, startup stops with an error instead of creating an account with a weak password. **Change the password** on a server reachable by others |
| `COOKIE_SECURE` | `true`/`false` — sends the session cookie only over HTTPS; set to `true` behind TLS |
| `SESSION_TTL_DAYS` | Login session length in days. Default `30` |

> **💡 Free token limits.** 2 connections, 400 sq° of areas in total, 50 followed ships. Beyond the limits the app leaves out the largest areas and the ships silent for longest, and reports it in **AIS Diagnostics**. Use **a different token for each installation** of the app. Commercial use, including a nonprofit's website or internal tool, requires a paid plan.
>
> The old AISStream keys (`AIS_API_KEY`, `FOLLOW_AIS_API_KEY`, `HEATMAP_AIS_API_KEY`) are no longer used: without `OPEN_WATERS_API_KEY` the app does not start.

### `app.config.properties` — operating parameters

![Settings — Parameters: configuration fields grouped by category with description.](images/22-impostazioni-parametri.png)

Contains thresholds and parameters (time windows, radii, retention, berths, score weights). Format `KEY=value`, each parameter documented by a comment in the file. **You can also edit them from the interface** at **⚙ Settings → Parameters** (more convenient). Either way, you need to **restart the server** to apply them (read only at startup). Examples:

| Key | Meaning | Default |
|---|---|---|
| `SOG_FERMA_KN` | Speed (knots) below which a ship is "stationary" | `0.5` |
| `ACTIVE_WINDOW_HOURS` | Hours a moving ship stays among the "current" ones | `6` |
| `PORT_WINDOW_HOURS` | Hours a ship in port stays among the "current" ones | `24` |
| `POLL_INTERVAL_MS` | Interface refresh interval (ms) | `300000` |
| `AIS_OUTAGE_CHECK` | Enables AIS outage detection | `true` |
| `AIS_OUTAGE_SILENCE_MIN` | Minutes without signals before checking Open Waters' status | `10` |
| `AIS_MAX_AREA_SQDEG` | Maximum total size of the areas, in sq° (`0` = unlimited) | `400` |
| `AIS_MAX_MMSI` | Maximum followed ships in the stream (`0` = unlimited) | `50` |
| `SEARCH_LOOKUP_TIMEOUT_SEC` | Maximum wait for a position when searching or re-following a ship | `420` |
| `HEATMAP_ENABLED` | Enables coverage map collection (requires the World plan) | `false` |
| `AREA_SILENT_THRESHOLD_MIN` | Minutes without AIS signal before an area is "in [fallback mode](#ais-diagnostics)" | `20` |
| `FALLBACK_MAX_REQ_PER_HOUR` | Max requests/hour (ShipFinder+MyShipTracking combined, all areas) in fallback mode | `90` |
| `FALLBACK_CIRCUIT_TRIP_COUNT` | 403/429 failures (across distinct ships) that pause a source | `5` |
| `FALLBACK_CIRCUIT_TRIP_WINDOW_MIN` | Time window for counting those failures | `10` |
| `FALLBACK_CIRCUIT_COOLDOWN_MIN` | Minutes a source stays paused after a suspected block | `30` |
| `MAX_READINGS_PER_TYPE` | Maximum readings kept per message type | `100000` |
| `BERTH_CLUSTER_EPS_M` | Mooring-to-berth clustering radius (meters) | `80` |
| `BERTH_MIN_PTS` | Minimum nearby moorings to form a berth | `3` |
| `BERTH_MIN_MOORINGS` | Minimum moorings before characterizing a berth | `10` |
| `BERTH_DOMINANT_PCT` | Percentage a category must exceed to name the berth | `60` |
| `BERTH_RECOMPUTE_MIN` | Minutes between one automatic berth recomputation and the next | `30` |
| `HEATMAP_GRID_DEG` | Coverage map cell size, in degrees (~28 km) | `0.25` |
| `HEATMAP_FLUSH_SEC` | How often (seconds) counts are written to disk | `10` |
| `GROUP_ACTIVITY_LOG_RETENTION_DAYS` | Retention (days) of the group activity log (see above) | `90` |
| `TRANSIT_STOP_MIN_H` | Minimum hours in an area for a visit to count as a **call** rather than a mere crossing (transit-area search and area-change notification) | `3` |
| `TRANSIT_STOP_MAX_SOG_KN` | Minimum observed speed below which the ship counts as genuinely stopped (recent visits only, whose positions are still stored) | `0.5` |
| `TRANSIT_MIN_KN` | Minimum implied average speed of a direct passage between two areas: below it, the elapsed time counts as too long | `4` |
| `TRANSIT_MIN_SLACK_H` | Floor of the time limit, so nearby areas are not penalised | `12` |
| `TRANSIT_MAX_GAP_DAYS` | Cap of the time limit, whatever the distance | `30` |
| `TRANSIT_MAX_ROWS` | Maximum ships returned by one transit-area search | `500` |
| `AREA_CHANGE_REQUIRE_STOP` | Fire the area-change notification only if the ship **called** at the origin area | `true` |
| `AREA_CHANGE_REQUIRE_PLAUSIBLE_TIME` | Fire it only if the origin call is recent enough to explain the arrival | `true` |
| `AREA_CHANGE_SKIP_OVERLAPPING` | No area-change notification between two areas whose boxes overlap | `true` |
| `RISK_*` | Risk score weights and thresholds (see comments in the file) | various |

### `bounding-boxes.json` — area definitions

Lists the monitoring areas. **The recommended way to manage them is the 🗺 Areas screen** (which rewrites this file on its own). You can edit it by hand for initial provisioning; if so, **restart** the app.

Each area:

```json
"bari": { "name": "Porto di Bari", "keyword": "BARI", "sw": [40.95, 16.60], "ne": [41.30, 17.10] }
```

| Field | Meaning |
|---|---|
| key (`bari`) | Internal area identifier (also used by `BBOX_PRESET`) |
| `name` | Name shown in the interface |
| `keyword` | (Optional, can be `null`) filters "Expected ships" by destination |
| `sw` | South-West corner `[lat, lon]` in decimal degrees |
| `ne` | North-East corner `[lat, lon]` in decimal degrees |

> Manual edits to this file while the app is running only take effect after a restart. If you use the Areas screen, the file's formatting gets normalized (stays valid, but indentation changes).

---

## Backup, restore, and deploy

![Settings — Backup tab: download and export data, restore a backup.](images/23-impostazioni-backup.png)

From **⚙ Settings → Backup** (visible only to administrators) you **download a backup** of the database, **restore** a saved backup, and **export** data.

- **Restoring** a database replaces **all** current data (irreversible): download a backup first. After restoring, data is reassigned to the correct area based on coordinates. Restoring **does not** re-trigger VesselFinder/MarineTraffic scraping (the data is already in the restored DB).
- **Coverage map** data lives in a **separate database**, exportable/importable on its own and still included in the full backup.
- **Automatic backups:** every 2 hours and at shutdown. The last 5 are kept, plus one per day for a week, the last 5 manual ones and the last "full" backup if later ones suddenly shrink. An empty database is never saved automatically, and a copy of the current data is saved before every restore.
- **Auto-restore at startup:** if the database doesn't exist, or was left empty by an interrupted restore, the app recovers the newest backup that contains data. An area emptied with "Clear data" is not restored. If an area is shared with other users, only an administrator can clear its data.
- **Where backups live:** on the server's disk, in the `data/backups/` folder, next to the database. On **DigitalOcean App Platform** that disk is not permanent: every update or restart of the container deletes **both** the database and the backups. There, enable the **external copy** on an S3-compatible storage, for example Backblaze B2 (10 GB free): the app saves a copy every hour and recovers it by itself when it starts empty. The `BACKUP_S3_…` variables and the steps to create the storage are in the technical documentation, section "External backup copy".
- **Before an update** press **💾 Save now** and wait a minute: otherwise up to an hour of data can be lost.
- **If data disappears:** keep the `data/lifecycle.log` file and the server log lines marked `[LIFECYCLE]`: they tell how the app stopped and what it found when it restarted.

---

## Credits

AIS data comes from **[Open Waters AIS](https://openwaters.io/ais/)**, which aggregates **[AISHub](https://www.aishub.net)**, volunteer receivers and Nordic coastal authorities; attribution is shown on every map. When a monitoring session goes silent, the app reads Open Waters' public status to tell a service outage from a quiet area.
