"""Free Music sources: CC / public-domain full audio + licensed previews.

Sources (all defensive, cached, timeout-bounded; ``fetch`` injectable):

- ``openverse``  api.openverse.org/v1/audio/ -- CC audio search with the
  licence returned per track and a direct audio ``url``. Works
  anonymously (tight rate limits); set ``OPENVERSE_CLIENT_ID`` +
  ``OPENVERSE_CLIENT_SECRET`` for an OAuth2 client-credentials token
  and much higher limits.
- ``archive``    archive.org advancedsearch + metadata -- only items
  whose ``licenseurl`` is Creative Commons / public domain, with a
  direct mp3/ogg/m4a file from the item metadata.
- ``ccmixter``   ccmixter.org/api/query -- CC remixes/samples with
  direct download files and licence name/URL.
- ``freesound``  freesound.org/apiv2 -- CC sounds/samples; needs
  ``FREESOUND_API_KEY`` (free). Without it the source reports a clear
  disabled status and nothing is called. Playable HQ mp3 previews.
- ``musopen``    public-domain classical via the Internet Archive
  ``musopen`` collection (Musopen has no direct public API), labelled
  as Musopen; only items with a direct audio file + CC0/public-domain
  licence are returned.
- ``napster``    licensed catalogue, optional: ``NAPSTER_API_KEY``
  (partnership). Search/metadata + licensed 30s preview only.
- ``7digital``   licensed catalogue, optional: ``SEVENDIGITAL_API_KEY``
  + ``SEVENDIGITAL_API_SECRET`` (OAuth1-signed, partnership).
  Search/metadata (+ preview URL only when the response carries one);
  never fake playback.

Every track is normalized to::

    {id, title, artist, album, duration, durationMs, thumbnail,
     audioUrl, license, licenseUrl, source, sourceUrl, attribution,
     previewOnly, playable}

``duration`` is seconds (float) or None. ``audioUrl`` is a direct,
full-length file for the CC/public-domain sources; for Freesound it
is the HQ preview of the (full) sound; for Napster a licensed preview
(``previewOnly: True``); for 7digital it may be None (metadata only).

Keys come from the environment only and are redacted from errors.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Optional

USER_AGENT = "Tunely/1.0 (https://github.com/aniruthramidi/tunely)"
DEFAULT_TIMEOUT_SECONDS = 12.0
CACHE_TTL_SECONDS = 3600.0

SOURCES = ("openverse", "archive", "ccmixter", "freesound", "musopen",
           "napster", "7digital")
# Sources searched by source=all even when unconfigured (they either
# need no key or report their disabled state in `errors`).
FREE_SOURCES = ("openverse", "archive", "ccmixter", "freesound", "musopen")

SOURCE_LABELS = {
    "openverse": "Openverse",
    "archive": "Internet Archive",
    "ccmixter": "ccMixter",
    "freesound": "Freesound",
    "musopen": "Musopen",
    "napster": "Napster",
    "7digital": "7digital",
}

_AUDIO_EXTS = (".mp3", ".ogg", ".oga", ".m4a", ".opus", ".wav", ".flac")
_CC_LICENSE_CODES = frozenset({
    "by", "by-nc", "by-nc-nd", "by-nc-sa", "by-nd", "by-sa",
})
_OPENVERSE_LICENSE_CODES = tuple(sorted(_CC_LICENSE_CODES | {"cc0", "pdm"}))

__all__ = [
    "CACHE_TTL_SECONDS", "FREE_SOURCES", "SOURCE_LABELS", "SOURCES",
    "FreeMusicClient", "FreeMusicError", "FreeMusicNotConfigured",
    "default_free_music_client", "free_music_status", "normalize_track",
]


class FreeMusicError(RuntimeError):
    def __init__(self, message: str, *, status: Optional[int] = None,
                 source: Optional[str] = None):
        super().__init__(message)
        self.status = status
        self.source = source


class FreeMusicNotConfigured(FreeMusicError):
    """Source needs env keys that are absent; nothing was called."""


def _env(name: str) -> Optional[str]:
    value = (os.getenv(name) or "").strip()
    return value or None


def _s(value: Any) -> Optional[str]:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _first_str(*values: Any) -> Optional[str]:
    for value in values:
        found = _s(value)
        if found:
            return found
    return None


def _num(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = value.strip()
        if ":" in text:  # "3:01" / "1:02:03"
            parts = text.split(":")
            try:
                total = 0.0
                for part in parts:
                    total = total * 60 + float(part)
                return total
            except ValueError:
                return None
        try:
            return float(text)
        except ValueError:
            return None
    return None


def _http_url(value: Any) -> Optional[str]:
    text = _s(value)
    if text and text.startswith(("http://", "https://")):
        return text
    return None


def normalize_track(*, source: str, raw_id: Any, title: Any, artist: Any,
                    audio_url: Any, license_name: Any = None,
                    license_url: Any = None, source_url: Any = None,
                    thumbnail: Any = None, duration_seconds: Any = None,
                    album: Any = None, attribution: Any = None,
                    preview_only: bool = False) -> Optional[dict]:
    """One normalized Free Music track, or None if unusable."""
    title_text = _s(title)
    if not title_text:
        return None
    audio = _http_url(audio_url)
    if audio is None and source not in ("napster", "7digital"):
        return None  # CC sources must carry a direct playable file
    duration = _num(duration_seconds)
    if duration is not None and duration <= 0:
        duration = None
    artist_text = _s(artist) or "Unknown artist"
    license_text = _s(license_name) or "See source"
    return {
        "id": f"{source}:{_s(raw_id) or title_text}",
        "title": title_text,
        "artist": artist_text,
        "album": _s(album),
        "duration": duration,
        "durationMs": int(duration * 1000) if duration else None,
        "thumbnail": _http_url(thumbnail),
        "audioUrl": audio,
        "license": license_text,
        "licenseUrl": _http_url(license_url),
        "source": source,
        "sourceLabel": SOURCE_LABELS.get(source, source),
        "sourceUrl": _http_url(source_url),
        "attribution": _s(attribution) or
            f'"{title_text}" by {artist_text} ({license_text}) '
            f"via {SOURCE_LABELS.get(source, source)}",
        "previewOnly": bool(preview_only),
        "playable": audio is not None,
    }


def _cc_license_name(license_url: Optional[str]) -> Optional[str]:
    """Return a recognized CC/public-domain label from an official URL."""
    if not license_url:
        return None
    try:
        parsed = urllib.parse.urlsplit(license_url)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or parsed.hostname not in (
            "creativecommons.org", "www.creativecommons.org"):
        return None
    path = parsed.path.lower().rstrip("/")
    if path == "/publicdomain/zero/1.0":
        return "CC0 1.0 (public domain)"
    if path == "/publicdomain/mark/1.0":
        return "Public Domain Mark 1.0"
    match = re.fullmatch(
        r"/licenses/(by|by-nc|by-nc-nd|by-nc-sa|by-nd|by-sa)/([0-9]+(?:\.[0-9]+)*)",
        path,
    )
    if match:
        return f"CC {match.group(1).upper()} {match.group(2)}"
    return None


def _default_fetch(url: str, headers: Optional[dict] = None,
                   data: Optional[bytes] = None,
                   method: str = "GET") -> tuple[int, Any]:
    request = urllib.request.Request(
        url, data=data, method=method,
        headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                 **(headers or {})})
    try:
        with urllib.request.urlopen(
                request, timeout=DEFAULT_TIMEOUT_SECONDS) as response:
            body = response.read()
            status = response.status
    except urllib.error.HTTPError as e:
        body, status = e.read(), e.code
    text = body.decode("utf-8", "replace")
    try:
        return status, json.loads(text)
    except (ValueError, TypeError):
        return status, text


class FreeMusicClient:
    """All Free Music sources behind one cached, defensive client.

    ``fetch(url, headers=None, data=None, method='GET') ->
    (status, parsed_json_or_text)`` is injectable for tests. Env keys
    are read per call so tests / Vercel env changes apply immediately.
    """

    def __init__(self, fetch: Optional[Callable] = None):
        self._fetch = fetch or _default_fetch
        self._cache: dict[str, tuple[float, Any]] = {}
        self._lock = threading.Lock()
        self._openverse_token: Optional[tuple[float, str]] = None

    # -- plumbing ----------------------------------------------------- #
    def _redact(self, text: Any) -> str:
        out = str(text)
        for name in ("OPENVERSE_CLIENT_SECRET", "FREESOUND_API_KEY",
                     "NAPSTER_API_KEY", "SEVENDIGITAL_API_SECRET"):
            secret = _env(name)
            if secret:
                out = out.replace(secret, "[redacted]")
        return out[:300]

    def _get(self, source: str, url: str,
             headers: Optional[dict] = None) -> Any:
        # One retry on transport failure: several of these public APIs
        # (ccMixter especially) intermittently close connections.
        last_error: Optional[Exception] = None
        for _attempt in range(2):
            try:
                status, payload = self._fetch(url, headers=headers)
                break
            except FreeMusicError:
                raise
            except Exception as e:
                last_error = e
        else:
            raise FreeMusicError(
                f"{SOURCE_LABELS[source]} request failed: "
                f"{self._redact(last_error)}",
                source=source) from last_error
        if status >= 400:
            detail = ""
            if isinstance(payload, dict):
                detail = _first_str(payload.get("detail"),
                                    payload.get("error"),
                                    payload.get("message")) or ""
            raise FreeMusicError(
                f"{SOURCE_LABELS[source]} returned {status}"
                + (f": {self._redact(detail)}" if detail else ""),
                status=status, source=source)
        return payload

    def _cached(self, key: str, loader: Callable[[], Any]) -> Any:
        now = time.time()
        with self._lock:
            hit = self._cache.get(key)
            if hit and now - hit[0] < CACHE_TTL_SECONDS:
                return hit[1]
        value = loader()
        with self._lock:
            self._cache[key] = (now, value)
        return value

    def status(self) -> dict:
        """Per-source configured/available state (no network)."""
        openverse_auth = bool(_env("OPENVERSE_CLIENT_ID")
                              and _env("OPENVERSE_CLIENT_SECRET"))
        freesound = bool(_env("FREESOUND_API_KEY"))
        napster = bool(_env("NAPSTER_API_KEY"))
        sevendigital = bool(_env("SEVENDIGITAL_API_KEY")
                            and _env("SEVENDIGITAL_API_SECRET"))
        return {
            "openverse": {
                "configured": True, "available": True,
                "authenticated": openverse_auth,
                "reason": None if openverse_auth else
                    "Anonymous Openverse access (tight rate limits). Set "
                    "OPENVERSE_CLIENT_ID + OPENVERSE_CLIENT_SECRET for "
                    "higher limits."},
            "archive": {"configured": True, "available": True,
                        "reason": None},
            "ccmixter": {"configured": True, "available": True,
                         "reason": None},
            "freesound": {
                "configured": freesound, "available": freesound,
                "reason": None if freesound else
                    "Set FREESOUND_API_KEY (free at freesound.org) to "
                    "enable Freesound."},
            "musopen": {"configured": True, "available": True,
                        "reason": "Public-domain classical via the "
                                  "Internet Archive musopen collection."},
            "napster": {
                "configured": napster, "available": napster,
                "reason": None if napster else
                    "Licensed catalogue: set NAPSTER_API_KEY (Napster "
                    "partnership) to enable search + previews."},
            "7digital": {
                "configured": sevendigital, "available": sevendigital,
                "reason": None if sevendigital else
                    "Licensed catalogue: set SEVENDIGITAL_API_KEY + "
                    "SEVENDIGITAL_API_SECRET (7digital partnership) to "
                    "enable search/metadata."},
        }

    def search(self, source: str, query: str = "",
               limit: int = 20) -> dict:
        """One source -> {source, query, results, error} (never raises
        for upstream/disabled problems; error carries the reason)."""
        source = (source or "").strip().lower()
        if source not in SOURCES:
            raise FreeMusicError(f"Unknown free-music source: {source}")
        query = (query or "").strip()[:200]
        limit = max(1, min(int(limit or 20), 50))
        key = f"{source}|{query.lower()}|{limit}"
        try:
            results = self._cached(
                key, lambda: getattr(self, f"_search_{source}")(query, limit)
                if source != "7digital"
                else self._search_sevendigital(query, limit))
            return {"source": source, "query": query,
                    "results": results, "error": None}
        except FreeMusicError as e:
            return {"source": source, "query": query, "results": [],
                    "error": self._redact(e)}
        except Exception as e:  # defensive: one source never 500s
            return {"source": source, "query": query, "results": [],
                    "error": self._redact(e)}

    def search_all(self, query: str = "", limit: int = 20) -> dict:
        """All free sources (+ licensed ones when configured), merged
        round-robin so no single source floods the list."""
        sources = list(FREE_SOURCES)
        status = self.status()
        for licensed in ("napster", "7digital"):
            if status[licensed]["configured"]:
                sources.append(licensed)
        per_source_limit = max(4, min(limit, 20))
        with ThreadPoolExecutor(max_workers=len(sources)) as pool:
            outcomes = list(pool.map(
                lambda s: self.search(s, query, per_source_limit), sources))
        merged: list[dict] = []
        errors: dict[str, str] = {}
        for outcome in outcomes:
            if outcome["error"]:
                errors[outcome["source"]] = outcome["error"]
        index = 0
        while len(merged) < limit:
            added = False
            for outcome in outcomes:
                if index < len(outcome["results"]) and len(merged) < limit:
                    merged.append(outcome["results"][index])
                    added = True
            if not added:
                break
            index += 1
        return {"source": "all", "query": (query or "").strip(),
                "results": merged, "errors": errors,
                "sources": sources}

    # -- Openverse ---------------------------------------------------- #
    def _openverse_headers(self) -> dict:
        client_id, secret = (_env("OPENVERSE_CLIENT_ID"),
                             _env("OPENVERSE_CLIENT_SECRET"))
        if not (client_id and secret):
            return {}
        now = time.time()
        if self._openverse_token and self._openverse_token[0] > now:
            return {"Authorization": f"Bearer {self._openverse_token[1]}"}
        body = urllib.parse.urlencode({
            "grant_type": "client_credentials",
            "client_id": client_id, "client_secret": secret}).encode()
        try:
            status, payload = self._fetch(
                "https://api.openverse.org/v1/auth_tokens/token/",
                headers={"Content-Type":
                         "application/x-www-form-urlencoded"},
                data=body, method="POST")
        except Exception:
            return {}  # fall back to anonymous rather than failing
        if status < 400 and isinstance(payload, dict) \
                and payload.get("access_token"):
            ttl = _num(payload.get("expires_in")) or 3600
            self._openverse_token = (now + max(60, ttl - 60),
                                     str(payload["access_token"]))
            return {"Authorization": f"Bearer {payload['access_token']}"}
        return {}

    def _search_openverse(self, query: str, limit: int) -> list[dict]:
        params = {"page_size": limit, "license_type": "all",
                  "license": ",".join(_OPENVERSE_LICENSE_CODES),
                  "filter_dead": "true"}
        if query:
            params["q"] = query
        url = "https://api.openverse.org/v1/audio/?" + \
            urllib.parse.urlencode(params)
        payload = self._get("openverse", url, self._openverse_headers())
        rows = payload.get("results") if isinstance(payload, dict) else None
        tracks = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            license_code = (_s(row.get("license")) or "").lower()
            license_url = _http_url(row.get("license_url"))
            license_name = _cc_license_name(license_url)
            if license_code not in _OPENVERSE_LICENSE_CODES or not license_name:
                continue
            duration_ms = _num(row.get("duration"))
            track = normalize_track(
                source="openverse", raw_id=row.get("id"),
                title=row.get("title"), artist=row.get("creator"),
                audio_url=row.get("url"), license_name=license_name,
                license_url=license_url,
                source_url=row.get("foreign_landing_url"),
                thumbnail=row.get("thumbnail"),
                duration_seconds=(duration_ms / 1000
                                  if duration_ms else None),
                attribution=row.get("attribution"))
            if track:
                tracks.append(track)
        return tracks

    # -- Internet Archive (+ Musopen) --------------------------------- #
    def _archive_search(self, ia_query: str, rows: int) -> list[dict]:
        params = [("q", ia_query), ("rows", rows), ("page", 1),
                  ("output", "json"), ("sort[]", "downloads desc")]
        for field in ("identifier", "title", "creator", "licenseurl",
                      "collection"):
            params.append(("fl[]", field))
        url = "https://archive.org/advancedsearch.php?" + \
            urllib.parse.urlencode(params)
        payload = self._get("archive", url)
        docs = []
        if isinstance(payload, dict):
            docs = (payload.get("response") or {}).get("docs") or []
        return [d for d in docs if isinstance(d, dict) and d.get("identifier")]

    def _archive_track(self, doc: dict, source: str) -> Optional[dict]:
        identifier = str(doc["identifier"])
        try:
            payload = self._get(
                source, "https://archive.org/metadata/"
                + urllib.parse.quote(identifier, safe=""))
        except FreeMusicError:
            return None
        if not isinstance(payload, dict):
            return None
        metadata = payload.get("metadata") or {}
        license_url = _first_str(metadata.get("licenseurl"),
                                 doc.get("licenseurl"))
        license_name = _cc_license_name(license_url)
        if not license_name:
            return None  # never infer a license from a collection name
        files = [f for f in payload.get("files") or []
                 if isinstance(f, dict) and _s(f.get("name"))
                 and str(f["name"]).lower().endswith(_AUDIO_EXTS)]
        if not files:
            return None
        # Prefer mp3, then smallest file (fastest start on mobile).
        files.sort(key=lambda f: (
            0 if str(f["name"]).lower().endswith(".mp3") else 1,
            _num(f.get("size")) or float("inf")))
        chosen = files[0]
        name = str(chosen["name"])
        title = _first_str(doc.get("title"), metadata.get("title"),
                           re.sub(r"\.[^.]+$", "", name))
        # Album-length items: name the track after its file when the
        # item holds several audio files.
        if len(files) > 1:
            file_title = re.sub(r"\.[^.]+$", "", name).replace("_", " ")
            if file_title and file_title.lower() not in (title or "").lower():
                title = file_title
        creator = doc.get("creator") or metadata.get("creator")
        if isinstance(creator, list):
            creator = ", ".join(str(c) for c in creator)
        return normalize_track(
            source=source, raw_id=identifier, title=title,
            artist=creator or ("Musopen" if source == "musopen"
                               else "Unknown artist"),
            album=_first_str(doc.get("title"), metadata.get("title")),
            audio_url="https://archive.org/download/"
                      + urllib.parse.quote(identifier, safe="")
                      + "/" + urllib.parse.quote(name),
            license_name=license_name, license_url=license_url,
            source_url=f"https://archive.org/details/{identifier}",
            thumbnail=f"https://archive.org/services/img/{identifier}",
            duration_seconds=chosen.get("length"))

    def _archive_tracks(self, docs: list[dict], source: str,
                        limit: int) -> list[dict]:
        if not docs:
            return []
        with ThreadPoolExecutor(max_workers=min(6, len(docs))) as pool:
            found = list(pool.map(
                lambda d: self._archive_track(d, source), docs))
        tracks, seen = [], set()
        for track in found:
            if track and track["id"] not in seen:
                seen.add(track["id"])
                tracks.append(track)
            if len(tracks) >= limit:
                break
        return tracks

    def _search_archive(self, query: str, limit: int) -> list[dict]:
        licence = ("(licenseurl:*creativecommons* "
                   "OR licenseurl:*publicdomain*)")
        ia_query = f"mediatype:audio AND {licence}"
        if query:
            safe = re.sub(r'[^\w\s-]', " ", query).strip()
            if safe:
                # Field-scoped: plain text search + downloads sort
                # surfaces old-time radio drama for music queries.
                ia_query += (f" AND (title:({safe}) OR creator:({safe})"
                             f" OR subject:({safe}))")
        docs = self._archive_search(ia_query, min(limit * 2, 24))
        return self._archive_tracks(docs, "archive", limit)

    def _search_musopen(self, query: str, limit: int) -> list[dict]:
        ia_query = "collection:musopen AND mediatype:audio"
        if query:
            safe = re.sub(r'[^\w\s-]', " ", query).strip()
            if safe:
                ia_query += f" AND ({safe})"
        docs = self._archive_search(ia_query, 34)
        tracks = self._archive_tracks(docs, "musopen", limit)
        if not tracks and query:
            # Broaden: Musopen-titled public-domain classical items.
            safe = re.sub(r'[^\w\s-]', " ", query).strip()
            docs = self._archive_search(
                "mediatype:audio AND (musopen) AND "
                "(licenseurl:*publicdomain* "
                "OR licenseurl:*creativecommons*)"
                + (f" AND ({safe})" if safe else ""), 24)
            tracks = self._archive_tracks(docs, "musopen", limit)
        return tracks

    # -- ccMixter ----------------------------------------------------- #
    def _search_ccmixter(self, query: str, limit: int) -> list[dict]:
        params: dict[str, Any] = {"f": "json", "limit": limit}
        if query:
            params["search"] = query
        url = "https://ccmixter.org/api/query?" + \
            urllib.parse.urlencode(params)
        payload = self._get("ccmixter", url)
        rows = payload if isinstance(payload, list) else []
        tracks = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            files = [f for f in row.get("files") or []
                     if isinstance(f, dict) and _http_url(f.get("download_url"))
                     and str(f.get("download_url")).lower()
                     .split("?")[0].endswith(_AUDIO_EXTS)]
            if not files:
                continue
            files.sort(key=lambda f: 0 if str(f["download_url"]).lower()
                       .endswith(".mp3") else 1)
            chosen = files[0]
            license_url = _http_url(row.get("license_url"))
            validated_license = _cc_license_name(license_url)
            if not validated_license:
                continue
            info = chosen.get("file_format_info") or {}
            track = normalize_track(
                source="ccmixter", raw_id=row.get("upload_id"),
                title=row.get("upload_name"),
                artist=_first_str(row.get("user_real_name"),
                                  row.get("user_name")),
                audio_url=chosen.get("download_url"),
                license_name=_first_str(row.get("license_name"),
                                        validated_license),
                license_url=license_url,
                source_url=row.get("file_page_url"),
                duration_seconds=info.get("ps") if isinstance(info, dict)
                else None)
            if track:
                tracks.append(track)
        return tracks

    # -- Freesound ---------------------------------------------------- #
    def _search_freesound(self, query: str, limit: int) -> list[dict]:
        key = _env("FREESOUND_API_KEY")
        if not key:
            raise FreeMusicNotConfigured(
                "Freesound is not configured. Set FREESOUND_API_KEY "
                "(free at freesound.org/apiv2/apply).", source="freesound")
        params = {"query": query or "music", "page_size": limit,
                  "fields": "id,name,username,duration,license,previews,"
                            "images,url,tags"}
        url = "https://freesound.org/apiv2/search/text/?" + \
            urllib.parse.urlencode(params)
        payload = self._get("freesound", url,
                            {"Authorization": f"Token {key}"})
        rows = payload.get("results") if isinstance(payload, dict) else None
        tracks = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            previews = row.get("previews") or {}
            images = row.get("images") or {}
            license_url = _http_url(row.get("license"))
            license_name = _cc_license_name(license_url)
            if not license_name:
                continue
            track = normalize_track(
                source="freesound", raw_id=row.get("id"),
                title=row.get("name"), artist=row.get("username"),
                audio_url=_first_str(previews.get("preview-hq-mp3"),
                                     previews.get("preview-lq-mp3"),
                                     previews.get("preview-hq-ogg")),
                license_name=license_name,
                license_url=license_url, source_url=row.get("url"),
                thumbnail=_first_str(images.get("waveform_m"),
                                     images.get("spectral_m")),
                duration_seconds=row.get("duration"))
            if track:
                tracks.append(track)
        return tracks

    # -- Napster (licensed, optional) --------------------------------- #
    def _search_napster(self, query: str, limit: int) -> list[dict]:
        key = _env("NAPSTER_API_KEY")
        if not key:
            raise FreeMusicNotConfigured(
                "Napster is not configured. Set NAPSTER_API_KEY "
                "(licensed partnership).", source="napster")
        params = {"apikey": key, "query": query or "music",
                  "type": "track", "per_type_limit": limit}
        url = "https://api.napster.com/v2.2/search?" + \
            urllib.parse.urlencode(params)
        payload = self._get("napster", url)
        rows = []
        if isinstance(payload, dict):
            rows = ((payload.get("search") or {}).get("data") or {}) \
                .get("tracks") or payload.get("tracks") or []
        tracks = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            album_id = _s(row.get("albumId"))
            track = normalize_track(
                source="napster", raw_id=row.get("id"),
                title=row.get("name"), artist=row.get("artistName"),
                album=row.get("albumName"),
                audio_url=row.get("previewURL"),
                license_name="Licensed preview (Napster)",
                source_url=_first_str(row.get("href"),
                                      "https://www.napster.com"),
                thumbnail=(f"https://api.napster.com/imageserver/v2/"
                           f"albums/{album_id}/images/300x300.jpg"
                           if album_id else None),
                duration_seconds=row.get("playbackSeconds"),
                preview_only=True)
            if track:
                tracks.append(track)
        return tracks

    # -- 7digital (licensed, optional) -------------------------------- #
    def _search_sevendigital(self, query: str, limit: int) -> list[dict]:
        key, secret = (_env("SEVENDIGITAL_API_KEY"),
                       _env("SEVENDIGITAL_API_SECRET"))
        if not (key and secret):
            raise FreeMusicNotConfigured(
                "7digital is not configured. Set SEVENDIGITAL_API_KEY + "
                "SEVENDIGITAL_API_SECRET (licensed partnership).",
                source="7digital")
        params = {"q": query or "music", "pageSize": str(limit),
                  "country": _env("SEVENDIGITAL_COUNTRY") or "IN",
                  "oauth_consumer_key": key,
                  "oauth_nonce": hashlib.sha1(
                      f"{time.time()}-{query}".encode()).hexdigest()[:16],
                  "oauth_signature_method": "HMAC-SHA1",
                  "oauth_timestamp": str(int(time.time())),
                  "oauth_version": "1.0"}
        shop_id = _env("SEVENDIGITAL_SHOP_ID")
        if shop_id:
            params["shopId"] = shop_id
        base = "https://api.7digital.com/1.2/track/search"
        param_string = "&".join(
            f"{urllib.parse.quote(k, safe='')}="
            f"{urllib.parse.quote(v, safe='')}"
            for k, v in sorted(params.items()))
        signature_base = "&".join([
            "GET", urllib.parse.quote(base, safe=""),
            urllib.parse.quote(param_string, safe="")])
        signing_key = urllib.parse.quote(secret, safe="") + "&"
        params["oauth_signature"] = base64.b64encode(hmac.new(
            signing_key.encode(), signature_base.encode(),
            hashlib.sha1).digest()).decode()
        url = base + "?" + urllib.parse.urlencode(params)
        payload = self._get("7digital", url)
        rows = _sevendigital_rows(payload)
        tracks = []
        for row in rows:
            track = normalize_track(
                source="7digital", raw_id=row.get("id"),
                title=row.get("title"), artist=row.get("artist"),
                album=row.get("album"),
                # Preview only when the licensed response carries one;
                # otherwise metadata-only (playable=False), never faked.
                audio_url=row.get("previewUrl"),
                license_name="Licensed (7digital)",
                source_url=row.get("url") or "https://www.7digital.com",
                thumbnail=row.get("image"),
                duration_seconds=row.get("duration"),
                preview_only=True)
            if track:
                tracks.append(track)
        return tracks


def _sevendigital_rows(payload: Any) -> list[dict]:
    """Defensive 7digital track/search parsing (JSON or XML)."""
    rows: list[dict] = []
    if isinstance(payload, dict):
        found = (((payload.get("response") or {}).get("searchResults")
                  or {}).get("searchResult") or [])
        if isinstance(found, dict):
            found = [found]
        for item in found if isinstance(found, list) else []:
            track = (item or {}).get("track") if isinstance(item, dict) \
                else None
            if not isinstance(track, dict):
                continue
            artist = track.get("artist") or {}
            release = track.get("release") or {}
            rows.append({
                "id": track.get("id"), "title": track.get("title"),
                "artist": artist.get("name") if isinstance(artist, dict)
                else artist,
                "album": release.get("title") if isinstance(release, dict)
                else None,
                "image": release.get("image") if isinstance(release, dict)
                else None,
                "duration": track.get("duration"),
                "previewUrl": _first_str(track.get("previewUrl"),
                                         track.get("preview_url")),
                "url": track.get("url"),
            })
        return rows
    if isinstance(payload, str) and "<" in payload:
        try:
            root = ET.fromstring(payload)
        except ET.ParseError:
            return rows
        for track in root.iter("track"):
            def text_of(tag: str) -> Optional[str]:
                el = track.find(tag)
                return el.text.strip() if el is not None and el.text else None
            artist_el = track.find("artist/name")
            release_title = track.find("release/title")
            release_image = track.find("release/image")
            rows.append({
                "id": track.get("id"), "title": text_of("title"),
                "artist": artist_el.text if artist_el is not None else None,
                "album": release_title.text
                if release_title is not None else None,
                "image": release_image.text
                if release_image is not None else None,
                "duration": text_of("duration"),
                "previewUrl": text_of("previewUrl"),
                "url": text_of("url"),
            })
    return rows


_default_client: Optional[FreeMusicClient] = None
_default_lock = threading.Lock()


def default_free_music_client() -> FreeMusicClient:
    """Shared singleton so the TTL cache survives across requests."""
    global _default_client
    with _default_lock:
        if _default_client is None:
            _default_client = FreeMusicClient()
        return _default_client


def free_music_status() -> dict:
    return default_free_music_client().status()
