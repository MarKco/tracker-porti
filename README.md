<h1 align="center">🚢 Tracker Porti</h1>

<p align="center">
  <img src="public/icons/icon-512.png" alt="Tracker Porti" width="140">
</p>

<p align="center">
  <b>Real-time AIS vessel tracking, risk scoring and port analytics for one or more geographic areas.</b>
</p>

Tracker Porti connects to [Open Waters AIS](https://openwaters.io/ais/), collects the AIS messages that ships broadcast, analyses them, computes a **risk score** (potential weapons transport) for every vessel, and shows everything on interactive maps and tables. It enriches vessel data from external sources (VesselFinder, MarineTraffic, ShipFinder, MyShipTracking, Equasis, Global Fishing Watch), screens against **sanctions** lists (OFAC / EU / UK / UN) and **Port State Control** (Paris/Tokyo MoU), and can send notifications in-app, to Telegram, or to outbound webhooks.

Areas are added and removed at runtime — no restart, no code changes — so the app works for any port.

## ✨ Features

- **Multi-area monitoring** — each area has its own independent AIS stream.
- **Live map & tables** — present ships, past ships, and aggregate traffic statistics.
- **Follow ships anywhere** — a dedicated stream tracks chosen vessels worldwide, with ShipFinder/MyShipTracking as position backup when AIS goes dark.
- **Fallback mode** — per area, automatic (on prolonged AIS silence) or manually forced (for spots with structurally thin AIS coverage); switches to scraping-based position recovery and new-ship discovery via port arrivals, with a shared hourly request budget, source rotation and a circuit breaker keeping scrape volume ban-safe.
- **Risk score (0–100)** — from AIS behaviour + external data; signal weights editable live.
- **Sanctions & PSC screening**, **Global Fishing Watch** behavioural events, **Equasis** ownership lookup.
- **Automatic berth detection**, **ship-to-ship rendezvous** detection, **historical replay**.
- **Transit-area search** — find the ships that called at two of your areas and sailed between them, with a replay of the last trip.
- **Notifications** — in-app, Telegram (with static maps), and outbound webhooks (Slack/Discord/SIEM).
- **Coverage heatmap**, **GeoJSON/KML export**, **installable PWA**, multi-user auth with roles and groups.

## 🚀 Quick start

**Requirements:** Node.js **≥ 22.5** (uses the built-in `node:sqlite` — no native DB deps).

```bash
git clone <repo-url> && cd tracker-porti
npm install
cp local.properties.example local.properties   # then set at least OPEN_WATERS_API_KEY
npm start                                        # → http://localhost:3000
```

Development with auto-reload: `npm run dev`. Lint / format: `npm run lint` / `npm run format`.

You need an [Open Waters AIS](https://openwaters.io/account) token in `local.properties` (`OPEN_WATERS_API_KEY`), free for non-commercial use. See the technical docs below for all configuration keys and the token's limits.

## 📚 Documentation

| Document | For whom |
|---|---|
| **User manual** — 🇬🇧 [Markdown](docs/manuale/manuale.en.md) · [HTML](docs/manuale/index.en.html) · [PDF](docs/manuale/manuale.en.pdf) · 🇮🇹 [Markdown](docs/manuale/manuale.md) · [HTML](docs/manuale/index.html) · [PDF](docs/manuale/manuale.pdf) | End users (everyday use). Also served in-app at `/manuale/`. |
| **Admin manual** — 🇬🇧 [Markdown](docs/manuale_admin/manuale_admin.en.md) · [HTML](docs/manuale_admin/index.en.html) · [PDF](docs/manuale_admin/manuale_admin.en.pdf) · 🇮🇹 [Markdown](docs/manuale_admin/manuale_admin.md) · [HTML](docs/manuale_admin/index.html) · [PDF](docs/manuale_admin/manuale_admin.pdf) | Administrators (users/groups, config files, risk model, logs). Served in-app at `/manuale_admin/` (admin only). |
| **Technical documentation** — [English](docs/technical/README.en.md) · [Italiano](docs/technical/README.it.md) | Developers: architecture, data model, configuration, every feature in depth. |

## 🧰 Stack

Node.js + Express backend · SQLite via built-in `node:sqlite` · vanilla HTML/CSS/JS frontend (ES modules, no build step) · `ws` for the AIS WebSocket.

## 📄 License

[GNU General Public License v3.0](LICENSE).
