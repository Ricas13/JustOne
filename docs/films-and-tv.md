# Films and TV

An optional part of JustOne. It builds a separate library of films and series from your lists, as small STRM files that Jellyfin or Emby can scan. Playback always goes through Dispatcharr, on the same connections and the same count as Live TV.

It is **off** until you set `VOD_KEY`. It runs in its own container, so stopping it does not affect Live TV.

Only add content that you have the right to stream.

## How it works

1. The service asks JustOne for your lists and reads their films and series once a day.
2. It looks up title details slowly, one at a time, and writes a library file only when the ID, or the name and year, are clear. Everything else is held back and shown on the page.
3. When you press play, the service checks how many connections are free and asks Dispatcharr to open the film. Dispatcharr decides, counts and opens every connection.

Equal lists count as one catalogue. Each extra list only adds connections, and lists you add in JustOne later are connected automatically.

## Before you start

- **Connections.** Live TV, films and series share every connection of every list, first come first served. You set the number per list in **Provider Playlists**. When all are in use, the next person gets an error, and a channel change can fail if someone else takes the connection first. If that happens too often, add lists, or keep some connections for Live TV in **Settings**: films may then use `all connections − kept for Live TV − extra kept free`.
- **Dispatcharr** 0.34.1 or 0.35.0. Other versions are untested. Make a Dispatcharr backup first.
- **Network.** JustOne, Dispatcharr and the media server must all be on the Docker network `media_net`.

## Install

Run these in the JustOne folder on the server.

1. Create the key:

   ```bash
   grep -q '^VOD_KEY=.' .env || echo "VOD_KEY=$(openssl rand -hex 32)" >> .env
   ```

2. Copy the plugin into Dispatcharr. This assumes its container is called `dispatcharr`:

   ```bash
   docker exec dispatcharr mkdir -p /data/plugins && docker cp vod/dispatcharr-plugin/justone_vod_bridge dispatcharr:/data/plugins/
   ```

3. In Dispatcharr, open **Plugins**, press reload, and switch on **JustOne VOD bridge**. Dispatcharr lists what the plugin may do and asks you to confirm. It needs network access because it answers on port 9655, which should stay inside `media_net`. Do not publish that port.

4. Start JustOne and the new service:

   ```bash
   docker compose --profile vod up -d --build
   ```

   JustOne restarts, so Live TV can stop for a moment.

5. In JustOne, open **Films & TV**:
   - Press **Connect lists**. You see what will happen before you confirm. It adds one film account per list in Dispatcharr and joins it with the Live TV account of the same login. Nothing is imported.
   - Press **Settings** and check the numbers. The first run makes 500 films and 50 series.
   - Press **Start**.

6. Give the media server the library folder. For Jellyfin in Docker, add this line to its `volumes`, with the full path to your JustOne folder, and recreate the container:

   ```yaml
   - /opt/justone/vod-library:/vod-library:ro
   ```

7. In Jellyfin, add a library of type **Movies** with the folders under `/vod-library/Films`, and one of type **Shows** with the folders under `/vod-library/TV`. Add the language folders you want (`Films/EN`, `Films/PT`, …), either together in one library or one library per language. Switch off chapter images, trickplay and intro detection for these libraries: they would open every film.

## Growing

Raise the two numbers in **Settings**. At one title per second, details of 165,000 films take about 46 hours, once. At most 20,000 new titles are added per folder and day, because Jellyfin 12.0 to 12.4 has a bug with very large additions.

`OTHER` holds titles without a recognised language. A 4K copy is used only when no other copy of the title plays. Adult titles are left out unless `VOD_INCLUDE_ADULT=true`.

A title that leaves your lists keeps its file for 7 days. If more than 10% would go at once, nothing is removed until you confirm it on the page.

`TMDB_API_KEY` (free) is optional. With it every title is checked against TMDB. Without it the IDs from your lists are used as they are.

## Titles the provider refuses

Providers list titles that they no longer send. JustOne checks for this about once a second, only while nobody is watching anything on any list, and starts with the languages under **Check these languages first** in **Settings**.

- It reads only the first answer. A good title answers with the address of a video server, which is not opened. If a provider sends the video straight away instead, checking stops.
- A title is hidden from the library when every list refuses it, and still does most of a day later. It is checked again every week and comes back when it plays. Good titles are checked again after about a month.
- For a series, up to three episodes are tried. It is hidden only when all of them are refused, so single episodes can still fail.
- Refusals count only while the same list still sends another title. If more than 30% of everything checked is refused, nothing more is hidden until you confirm it on the page.
- Setting it to **Off** brings all hidden titles back.

## If something is wrong

| You see | Meaning |
| --- | --- |
| "installed … but not switched on yet" | Step 3 is not finished |
| "bridge is not reachable" | The plugin is off, or Dispatcharr is not on `media_net`. Films are refused; Live TV carries on |
| A film does not start, the player shows an error | Usually every connection is in use. The page shows how many are free |
| "Did not play … the provider answered 403" or 404 | The provider lists this title but refuses to send it. JustOne tries your other lists first, and asks again after a minute. No setting can fix it. It is checked next, and hidden if this lasts |
| "Dispatcharr cannot recognise this login" | That list is not used for films. Its Live TV account is left as it was |
| An app cannot play, but the Jellyfin website can | The app opens the address in the file itself. Set `VOD_PUBLIC_URL` to one that it can reach on your home network, and publish port 8100 there. Never expose it to the internet |

Anyone who can read a library file and reach the service can play that title.

## Undo

Stop and remove the service. Live TV is not affected:

```bash
docker compose --profile vod rm -sf justone-vod
```

Then remove the two libraries in Jellyfin, delete the accounts named `JustOne VOD | …` and the server groups named `JustOne login …` in Dispatcharr, and switch off the plugin. The folders `vod-data` and `vod-library` can be deleted. To hide the page, empty `VOD_KEY` in `.env` and run `docker compose up -d`.
