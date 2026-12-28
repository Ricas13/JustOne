# JustOne

JustOne is a small internal service that builds a clean, de-duplicated catalogue from several configured sources and republishes it as a single playlist, guide data and a stream proxy for an internal media server.

It runs as one container, keeps its state in `/data`, and is not meant to be exposed publicly.

## What it does

- Reads the configured sources and normalises names, groups and identifiers.
- Matches entries against a reference list, drops duplicates and anything unmatched, and orders the result consistently.
- Publishes the result as a playlist plus guide data for internal consumers.
- Proxies streams internally, with ordered failover between sources.
- Provides an authenticated admin interface for sources, diagnostics and settings.
- Optionally builds an on-demand library in a second container, off by default: see `docs/films-and-tv.md`.

## Quick start

```bash
cp .env.example .env
# Set a long random ADMIN_KEY in .env
docker compose up -d --build
```

Then open the admin interface on the host and port you configured, and sign in with `ADMIN_KEY`.

## Configuration

All settings are environment variables; `.env.example` lists every option with a short comment. Keep real keys and URLs in `.env` only, never in the repository.

### How sources are read

- On-demand entries are skipped; only live entries are matched.
- If the reference list is unreachable and none was saved earlier, the built-in lineups are used.
- Times in event titles are read in `PROVIDER_EVENT_TIMEZONE`, except in the sections listed in `PROVIDER_EVENT_GROUP_TIMEZONES`.
- Undated fixtures are taken as today's. If one section gives a team two different opponents at overlapping times, those fixtures are held back until a date or the event calendar confirms one.

## Development

```bash
npm test      # run the test suite
npm run check # syntax check + tests
```

Node.js 20 or newer is required, and 22.13 or newer for the tests under `vod/`.

## Notes

- Everything under `/data` (snapshots, caches, settings) is generated and can be rebuilt by a refresh.
- A refresh can take several minutes with large sources; the last good result keeps being served meanwhile.
- Scans run at fixed times (05:00, 13:00 and 21:00 Lisbon time; change them under Settings). A restart serves the saved result and does not scan, unless one was missed. After an update that changes how channels are matched, press **Refresh catalogue**.
- Channel ordering rules are described in `docs/channel-ordering.md`.
