# SPDX-License-Identifier: AGPL-3.0-only
"""Bridge between the JustOne films and TV service and Dispatcharr's connection pool.

It never changes a connection counter itself: slots are only taken and returned with
Dispatcharr's own functions. It listens on its own small port because each call to
Dispatcharr's REST plugin endpoint leaves two Redis connections open.
"""
import hmac
import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

logger = logging.getLogger("plugins.justone_vod_bridge")

PORT = 9655
MAX_BODY = 262144
LEASES = "justone_vod:leases"
TAG = "justone-vod:"
ROLE = "vod"


def _redis():
    from core.utils import RedisClient
    return RedisClient.get_client()


def _text(value):
    return value.decode() if isinstance(value, bytes) else value


def _props(account):
    return account.custom_properties if isinstance(account.custom_properties, dict) else {}


class Plugin:
    name = "JustOne VOD bridge"
    version = "1.0.0"
    description = "Lets the JustOne films and TV service play through Dispatcharr."
    actions = [{"id": "audit", "label": "Return stuck connections"}]
    PUBLIC = ("ping", "usage", "accounts", "setup", "prepare", "sweep", "reserve", "release")

    # ---- service -------------------------------------------------------------
    def on_leader_acquired(self, context):
        self._settings = context.get("get_settings") or (lambda: context.get("settings") or {})
        context["start_service"](self._serve, name="bridge")

    def on_leader_lost(self, context):
        pass

    def _key(self):
        # Read at most every 5 seconds, so a changed key applies without a restart.
        cached = getattr(self, "_key_cache", None)
        if not cached or time.time() - cached[0] > 5:
            cached = self._key_cache = (time.time(), str((self._settings() or {}).get("key") or ""))
        return cached[1]

    def _serve(self, stop):
        plugin = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"
            timeout = 10

            def log_message(self, *args):
                pass

            def do_POST(self):
                from django.db import close_old_connections
                try:
                    key = plugin._key()
                    given = self.headers.get("x-bridge-key") or ""
                    if not key or not hmac.compare_digest(given.encode(), key.encode()):
                        code, out = 403, {"error": "refused"}
                    else:
                        size = int(self.headers.get("content-length") or 0)
                        body = json.loads(self.rfile.read(size) or b"{}") if 0 <= size <= MAX_BODY else {}
                        action = body.get("action")
                        if action not in plugin.PUBLIC:
                            code, out = 400, {"error": "unknown action"}
                        else:
                            code, out = 200, getattr(plugin, "_" + action)(body.get("params") or {})
                except Exception as exc:
                    # Only the type: messages can contain addresses or logins.
                    logger.warning("Bridge request failed: %s", type(exc).__name__)
                    code, out = 500, {"error": type(exc).__name__}
                finally:
                    close_old_connections()
                data = json.dumps(out).encode()
                self.send_response(code)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        server = None
        while server is None:
            try:
                server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
            except OSError:
                if stop.wait(1):
                    return
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            while not stop.is_set():
                try:
                    self._audit()
                except Exception as exc:
                    logger.warning("Bridge check failed: %s", type(exc).__name__)
                stop.wait(5)
        finally:
            server.shutdown()
            server.server_close()

    def run(self, action, params, context):
        if action == "audit":
            return {"status": "ok", "released": len(self._audit())}
        return {"status": "error", "message": "Unknown action"}

    # ---- connections ---------------------------------------------------------
    def _audit(self):
        """Return slots that nobody holds any more: expired holds and crashed workers."""
        from apps.m3u.connection_pool import release_profile_slot
        r, done = _redis(), []
        for lease, value in r.hgetall(LEASES).items():
            profile, until = _text(value).split("|")
            if float(until) < time.time() and r.hdel(LEASES, lease):
                release_profile_slot(int(profile), r)
                done.append(_text(lease))
        if not next(iter(r.scan_iter("live:worker:*:heartbeat")), None):
            return done  # no heartbeat at all: something else is wrong, so do nothing
        for key in list(r.scan_iter("vod_persistent_connection:*")):
            row = {_text(k): _text(v) for k, v in r.hgetall(key).items()}
            worker = row.get("worker_id") or ""
            if int(row.get("active_streams") or 0) <= 0 or not worker:
                continue
            host, _, pid = worker.rpartition("-")
            if r.exists(f"live:worker:{host}:{pid}:heartbeat"):
                continue
            if r.delete(key) and row.get("m3u_profile_id"):  # only one caller can win the delete
                release_profile_slot(int(row["m3u_profile_id"]), r)
                done.append(_text(key))
        return done

    def _ping(self, p):
        return {"ok": True, "version": self.version}

    def _usage(self, p):
        ids = [int(i) for i in p.get("profiles") or []][:500]
        values = _redis().mget([f"profile_connections:{i}" for i in ids]) if ids else []
        return {"used": {str(i): max(0, int(v or 0)) for i, v in zip(ids, values)}}

    def _reserve(self, p):
        from apps.m3u.connection_pool import reserve_profile_slot
        from apps.m3u.models import M3UAccountProfile
        r = _redis()
        profile = M3UAccountProfile.objects.select_related("m3u_account__server_group").get(id=int(p["profile"]))
        if _props(profile.m3u_account).get("justone_role") != ROLE:
            return {"reserved": False}
        ok = reserve_profile_slot(profile, r)[0]
        if ok:
            r.hset(LEASES, str(p["lease"]), f"{profile.id}|{time.time() + min(30, int(p.get('ttl', 15)))}")
        return {"reserved": bool(ok)}

    def _release(self, p):
        from apps.m3u.connection_pool import release_profile_slot
        r = _redis()
        value = r.hget(LEASES, str(p["lease"]))
        won = bool(value) and bool(r.hdel(LEASES, str(p["lease"])))
        if won:
            release_profile_slot(int(_text(value).split("|")[0]), r)
        return {"released": won}

    # ---- accounts ------------------------------------------------------------
    def _managed(self):
        from apps.m3u.models import M3UAccount
        live, vod = {}, {}
        for a in M3UAccount.objects.select_related("server_group").all():
            props = _props(a)
            source = str(props.get("justone_source_id") or "")
            if props.get("justone_managed") is True and source:
                if props.get("justone_role") == "filtered_m3u":
                    live[source] = a
                elif props.get("justone_role") == ROLE:
                    vod[source] = a
        return live, vod

    def _same_login(self, live, vod):
        from apps.m3u.connection_pool import get_profile_credential_fingerprint
        prints = [get_profile_credential_fingerprint(pr) for a in (live, vod) for pr in a.profiles.filter(is_active=True)]
        return bool(prints) and None not in prints and len(set(prints)) == 1

    def _accounts(self, p):
        """Lists that may play films: joined with their live account, same login, a real limit."""
        live, vod = self._managed()
        out = []
        for source, v in vod.items():
            a = live.get(source)
            main = v.profiles.filter(is_default=True).first()
            if not v.is_active or not main:
                continue
            reason = None
            if not a:
                reason = "no live account"
            elif not v.server_group_id or a.server_group_id != v.server_group_id:
                reason = "not joined with its live account"
            elif not self._same_login(a, v):
                reason = "login not recognised"
            limits = [x.max_streams for x in (a, v) if x] + [main.max_streams]
            if not reason and min(limits) < 1:
                reason = "no connection limit set"
            out.append({
                "source": source, "account": v.id, "profile": main.id, "limit": min(limits),
                "live_profiles": list(a.profiles.values_list("id", flat=True)) if a else [],
                "usable": reason is None, "reason": reason,
            })
        return {"accounts": out}

    def _setup(self, p):
        """Create or update one film account per list and join it with its live account.

        The only change to a live account is its server group, and only after both logins were
        proven equal: Dispatcharr refuses every channel of a grouped account it cannot recognise.
        """
        from django.db import transaction
        from apps.m3u.models import M3UAccount, M3UAccountProfile, ServerGroup
        apply = p.get("apply") is True
        live, vod = self._managed()
        wanted, report = {str(s["id"]): s for s in p.get("sources") or []}, []
        for source, s in wanted.items():
            a, v = live.get(source), vod.get(source)
            row = {"source": source, "name": str(s.get("name") or "")[:200]}
            report.append(row)
            if not a:
                row["result"] = "waiting: the list is not in Dispatcharr yet"
                continue
            if a.max_streams < 1:
                row["result"] = "skipped: the live account has no connection limit"
                continue
            if not apply:
                row["result"] = "ready" if v and v.is_active and v.server_group_id and v.server_group_id == a.server_group_id else "will be connected"
                continue
            with transaction.atomic():
                a = M3UAccount.objects.select_for_update().get(pk=a.pk)
                v = v or M3UAccount(account_type="XC", refresh_interval=0, priority=0)
                v.name = f"JustOne VOD | {row['name']} | {source}"[:200]
                v.server_url, v.username, v.password = s["server_url"], s["username"], s["password"]
                v.max_streams, v.is_active, v.refresh_interval = a.max_streams, True, 0
                v.user_agent_id = v.user_agent_id or a.user_agent_id
                # Nothing of this account may ever be imported: it exists only to play.
                v.custom_properties = {
                    **_props(v), "justone_managed": True, "justone_role": ROLE, "justone_source_id": source,
                    "enable_vod": False, "auto_enable_new_groups_live": False,
                    "auto_enable_new_groups_vod": False, "auto_enable_new_groups_series": False,
                }
                v.save()
                main = v.profiles.filter(is_default=True).first()
                if not main:
                    main = M3UAccountProfile.objects.create(
                        m3u_account=v, name=f"{v.name} Default"[:255], max_streams=v.max_streams,
                        is_default=True, is_active=True, search_pattern="^(.*)$", replace_pattern="$1")
                elif main.max_streams != v.max_streams:
                    main.max_streams = v.max_streams
                    main.save(update_fields=["max_streams"])
                if not self._same_login(a, v):
                    v.is_active = False
                    v.save()
                    row["result"] = "skipped: Dispatcharr cannot recognise this login, Live TV left as it is"
                    continue
                group = a.server_group or ServerGroup.objects.get_or_create(name=f"JustOne login {source}"[:100])[0]
                if a.server_group_id != group.id:
                    # update() on purpose: no save signals, so the live account is not refreshed.
                    M3UAccount.objects.filter(pk=a.pk).update(server_group=group)
                if v.server_group_id != group.id:
                    M3UAccount.objects.filter(pk=v.pk).update(server_group=group)
                row["result"] = "connected"
        for source, v in vod.items():
            if source not in wanted and v.is_active:
                report.append({"source": source, "name": "", "result": "switched off" if apply else "will be switched off"})
                if apply:
                    v.is_active = False
                    v.save()
        return {"applied": apply, "lists": report}

    # ---- titles --------------------------------------------------------------
    def _prepare(self, p):
        """Register one film or episode for one login, just before it is played.

        One private row per account and stream: Dispatcharr merges equal films of different
        lists, and then plays them from the wrong login.
        """
        from django.db import transaction
        from apps.m3u.models import M3UAccount
        from apps.vod.models import Episode, M3UEpisodeRelation, M3UMovieRelation, Movie, Series
        account = M3UAccount.objects.get(pk=int(p["account"]))
        if _props(account).get("justone_role") != ROLE:
            return {"error": "not a film account"}
        tag = f"{TAG}{p['kind']}:{account.pk}:{p['stream']}"[:255]
        with transaction.atomic():
            if p["kind"] == "movie":
                item = Movie.objects.filter(name=tag).first() or Movie(name=tag)
                relation, field = M3UMovieRelation, "movie"
            else:
                series = Series.objects.filter(name=f"{TAG}episodes").first() or Series.objects.create(name=f"{TAG}episodes")
                item = Episode.objects.filter(name=tag, series=series).first() or Episode(name=tag, series=series)
                relation, field = M3UEpisodeRelation, "episode"
            item.save()  # also moves updated_at, which the sweep looks at
            relation.objects.update_or_create(
                m3u_account=account, stream_id=str(p["stream"]),
                defaults={field: item, "container_extension": str(p.get("ext") or "mp4")[:10]})
        return {"uuid": str(item.uuid)}

    def _sweep(self, p):
        """Remove the private rows of titles nobody has played for a while."""
        from datetime import timedelta
        from django.utils import timezone
        from apps.vod.models import Episode, Movie
        limit = timezone.now() - timedelta(seconds=max(86400, int(p.get("older", 2 * 86400))))
        rows = {"name__startswith": TAG, "updated_at__lt": limit}
        return {"removed": Movie.objects.filter(**rows).delete()[0] + Episode.objects.filter(**rows).delete()[0]}
