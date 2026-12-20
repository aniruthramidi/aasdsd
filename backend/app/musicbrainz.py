"""MusicBrainz API client (metadata enrichment, no API key needed).

Talks to https://musicbrainz.org/ws/2/ with ``fmt=json`` and an
identifying User-Agent, per MusicBrainz etiquette
(https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting):

- at most ~1 request/second: a process-global rate limiter spaces
  upstream calls >= 1.1s apart (lock + monotonic clock; the lock is
  held across the fetch so call *starts* are really spaced);
- successful responses are cached in memory for 6h (MusicBrainz data
  changes slowly and caching is explicitly encouraged);
- HTTP 503 (rate limited upstream) is retried once, honouring
  ``Retry-After`` capped at 10s so a request never hangs for long.

``fetch`` / ``clock`` / ``sleep`` / ``cache_ttl`` are injectable for
tests. ``fetch(url, headers) -> (status, parsed_json, headers)``;
the default implementation is urllib-only.
"""
from __future__ import annotations

import copy
import difflib
import json
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

BASE_URL = "https://musicbrainz.org/ws/2/"
USER_AGENT = "Tunely/1.0 (https://github.com/aniruthramidi/tunely)"
DEFAULT_CACHE_TTL_SECONDS = 6 * 60 * 60  # 6h
DEFAULT_MIN_INTERVAL_SECONDS = 1.1
DEFAULT_MAX_RETRY_AFTER_SECONDS = 10.0
_MAX_CACHE_ENTRIES = 512

# search type -> (url segment, response list key)
_SEARCH_TYPES = {
    "artist": ("artist", "artists"),
    "release": ("release", "releases"),
    "recording": ("recording", "recordings"),
    "release-group": ("release-group", "release-groups"),
}
SEARCH_TYPES = tuple(_SEARCH_TYPES)


class MusicBrainzError(RuntimeError):
    """MusicBrainz unreachable / error payload / unusable response."""

    def __init__(self, message: str, *, status: Optional[int] = None,
                 retry_after: Optional[float] = None):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


# --------------------------------------------------------------------------- #
# Text matching helpers
# --------------------------------------------------------------------------- #
def _norm_text(value: Optional[str]) -> str:
    """Lowercase, strip accents/punctuation: 'Beyoncé!' -> 'beyonce'."""
    text = unicodedata.normalize("NFKD", value or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def name_similarity(a: Optional[str], b: Optional[str]) -> float:
    """0..1 similarity of two names/titles (1.0 = same after cleanup)."""
    na, nb = _norm_text(a), _norm_text(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ratio = difflib.SequenceMatcher(None, na, nb).ratio()
    if na in nb or nb in na:  # "Arijit Singh" vs "Arijit Singh feat. X"
        ratio = max(ratio, 0.9)
    return ratio


def _is_close_match(query: Optional[str], *candidates: Optional[str]) -> bool:
    return any(name_similarity(query, c) >= 0.85 for c in candidates if c)


_LUCENE_SPECIALS = re.compile(r'([+\-&|!(){}[\]^"~*?:\\/])')


def lucene_escape(text: str) -> str:
    """Escape Lucene query syntax so user text is matched literally."""
    return _LUCENE_SPECIALS.sub(r"\\\1", text or "")


def _field_query(field: str, value: str) -> str:
    return f'{field}:"{lucene_escape(value.strip())}"'


# --------------------------------------------------------------------------- #
# Normalization (MusicBrainz field names -> API shapes)
# --------------------------------------------------------------------------- #
def _names_by_count(raw: Any) -> list[str]:
    """genres/tags [{name, count}] -> [name, ...] most-voted first."""
    items = [i for i in raw or [] if isinstance(i, dict) and i.get("name")]
    items.sort(key=lambda i: -(i.get("count") or 0))
    out: list[str] = []
    for item in items:
        if item["name"] not in out:
            out.append(item["name"])
    return out


def _score(raw: dict) -> Optional[int]:
    try:
        return int(raw["score"]) if raw.get("score") is not None else None
    except (TypeError, ValueError):
        return None


def _artist_credit(raw: Any) -> Optional[str]:
    """[{name, joinphrase, artist}] -> 'A feat. B' (None when empty)."""
    parts = []
    for credit in raw or []:
        if not isinstance(credit, dict):
            continue
        name = credit.get("name") or (credit.get("artist") or {}).get("name")
        if name:
            parts.append(name + (credit.get("joinphrase") or ""))
    return "".join(parts).strip() or None


def _area_name(raw: Any) -> Optional[str]:
    return raw.get("name") if isinstance(raw, dict) else None


def normalize_artist(raw: Any, *, query_name: Optional[str] = None,
                     verified: Optional[bool] = None) -> Optional[dict]:
    if not isinstance(raw, dict) or not raw.get("id"):
        return None
    score = _score(raw)
    aliases: list[str] = []
    for alias in raw.get("aliases") or []:
        name = alias.get("name") if isinstance(alias, dict) else None
        if name and name not in aliases:
            aliases.append(name)
    if verified is None:
        # Verified = strong upstream score AND the name (or an alias)
        # actually matches what was asked for. A bare MBID lookup has
        # no score and no query: the caller passes verified=True.
        verified = bool(
            score is not None and score >= 90 and query_name
            and _is_close_match(query_name, raw.get("name"), *aliases))
    life = raw.get("life-span") or {}
    return {
        "entityType": "artist",
        "mbid": raw["id"],
        "name": raw.get("name"),
        "sortName": raw.get("sort-name"),
        "type": raw.get("type"),
        "gender": raw.get("gender"),
        "country": raw.get("country"),
        "area": _area_name(raw.get("area")),
        "beginArea": _area_name(raw.get("begin-area")),
        "disambiguation": raw.get("disambiguation") or None,
        "genres": _names_by_count(raw.get("genres")),
        "tags": _names_by_count(raw.get("tags")),
        "lifeSpan": {"begin": life.get("begin"), "end": life.get("end"),
                     "ended": bool(life.get("ended"))},
        "aliases": aliases,
        "score": score,
        "verified": verified,
    }


def normalize_release(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict) or not raw.get("id"):
        return None
    group = raw.get("release-group") or {}
    return {
        "entityType": "release",
        "mbid": raw["id"],
        "title": raw.get("title"),
        "date": raw.get("date") or None,
        "country": raw.get("country"),
        "status": raw.get("status"),
        "barcode": raw.get("barcode") or None,
        "packaging": raw.get("packaging"),
        "primaryType": group.get("primary-type"),
        "secondaryTypes": list(group.get("secondary-types") or []),
        "genres": _names_by_count(raw.get("genres")),
        "tags": _names_by_count(raw.get("tags")),
        "artistCredit": _artist_credit(raw.get("artist-credit")),
        "disambiguation": raw.get("disambiguation") or None,
        "score": _score(raw),
    }


def normalize_release_group(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict) or not raw.get("id"):
        return None
    return {
        "entityType": "release-group",
        "mbid": raw["id"],
        "title": raw.get("title"),
        "firstReleaseDate": raw.get("first-release-date") or None,
        "primaryType": raw.get("primary-type"),
        "secondaryTypes": list(raw.get("secondary-types") or []),
        "genres": _names_by_count(raw.get("genres")),
        "tags": _names_by_count(raw.get("tags")),
        "artistCredit": _artist_credit(raw.get("artist-credit")),
        "disambiguation": raw.get("disambiguation") or None,
        "score": _score(raw),
    }


def _credits(raw: dict) -> list[dict]:
    """artist-credit + artist relations -> [{mbid, name, role}]."""
    out: list[dict] = []
    seen: set[tuple] = set()

    def add(mbid, name, role):
        if not name:
            return
        key = (mbid, _norm_text(name), role)
        if key not in seen:
            seen.add(key)
            out.append({"mbid": mbid, "name": name, "role": role})

    for credit in raw.get("artist-credit") or []:
        if isinstance(credit, dict):
            artist = credit.get("artist") or {}
            add(artist.get("id"),
                credit.get("name") or artist.get("name"), "artist")
    for rel in raw.get("relations") or []:
        if not isinstance(rel, dict):
            continue
        artist = rel.get("artist") or {}
        if not artist.get("name"):
            continue
        role = rel.get("type") or "related"
        attributes = [a for a in rel.get("attributes") or [] if a]
        if attributes:
            role = f"{role} ({', '.join(attributes)})"
        add(artist.get("id"), artist["name"], role)
    return out


def normalize_recording(raw: Any) -> Optional[dict]:
    if not isinstance(raw, dict) or not raw.get("id"):
        return None
    length = raw.get("length")
    return {
        "entityType": "recording",
        "mbid": raw["id"],
        "title": raw.get("title"),
        "firstReleaseDate": raw.get("first-release-date") or None,
        "lengthMs": int(length) if isinstance(length, (int, float)) else None,
        "genres": _names_by_count(raw.get("genres")),
        "tags": _names_by_count(raw.get("tags")),
        "artistCredit": _artist_credit(raw.get("artist-credit")),
        "disambiguation": raw.get("disambiguation") or None,
        "score": _score(raw),
        "credits": _credits(raw),
    }


_NORMALIZERS = {
    "artist": normalize_artist,
    "release": normalize_release,
    "recording": normalize_recording,
    "release-group": normalize_release_group,
}


# --------------------------------------------------------------------------- #
# Rate limiter (process-global by default)
# --------------------------------------------------------------------------- #
class _RateLimiter:
    """Spaces upstream call starts >= min_interval apart.

    ``acquire`` must be called with ``lock`` held and the fetch made
    before releasing it, so concurrent callers cannot bunch up.
    """

    def __init__(self, min_interval: float = DEFAULT_MIN_INTERVAL_SECONDS,
                 clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.min_interval = min_interval
        self.clock = clock
        self.sleep = sleep
        self.lock = threading.Lock()
        self._last_start: Optional[float] = None

    def wait_turn(self) -> None:
        now = self.clock()
        start = now
        if self._last_start is not None:
            start = max(now, self._last_start + self.min_interval)
            if start > now:
                self.sleep(start - now)
        # Record the scheduled start even if an injected sleep does not
        # advance the injected clock.
        self._last_start = max(start, self.clock())


_GLOBAL_RATE_LIMITER = _RateLimiter()


# --------------------------------------------------------------------------- #
# Client
# --------------------------------------------------------------------------- #
class MusicBrainzClient:
    """Sync client; ``fetch``/``clock``/``sleep`` injectable for tests.

    With no clock/sleep/min_interval overrides the client shares the
    process-global rate limiter, so spacing holds across instances
    (e.g. one client per request). The cache is per instance, so
    production code should reuse one client (see
    ``default_musicbrainz_client``).
    """

    def __init__(self, base_url: str = BASE_URL, *,
                 timeout: float = 10.0,
                 fetch: Optional[Callable[..., tuple]] = None,
                 clock: Optional[Callable[[], float]] = None,
                 sleep: Optional[Callable[[float], None]] = None,
                 cache_ttl: float = DEFAULT_CACHE_TTL_SECONDS,
                 min_interval: Optional[float] = None,
                 max_retries: int = 1,
                 max_retry_after: float = DEFAULT_MAX_RETRY_AFTER_SECONDS):
        self.base_url = base_url if base_url.endswith("/") else base_url + "/"
        self.timeout = timeout
        self._fetch = fetch or self._urllib_fetch
        self._clock = clock or time.monotonic
        self._sleep = sleep or time.sleep
        self.cache_ttl = cache_ttl
        self.max_retries = max(0, max_retries)
        self.max_retry_after = max_retry_after
        if clock is None and sleep is None and min_interval is None:
            self._limiter = _GLOBAL_RATE_LIMITER
        else:
            self._limiter = _RateLimiter(
                DEFAULT_MIN_INTERVAL_SECONDS if min_interval is None
                else min_interval, clock=self._clock, sleep=self._sleep)
        self._cache: dict[str, tuple[float, Any]] = {}
        self._cache_lock = threading.Lock()

    # ------------------------------ transport ------------------------------ #
    def _urllib_fetch(self, url: str, headers: dict) -> tuple:
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as resp:
                body = resp.read().decode("utf-8", "replace")
                return resp.status, json.loads(body) if body else None, \
                    dict(resp.headers.items())
        except urllib.error.HTTPError as e:
            try:
                data = json.loads(e.read().decode("utf-8", "replace"))
            except Exception:
                data = None
            headers_out = dict(e.headers.items()) if e.headers else {}
            return e.code, data, headers_out

    def _cache_get(self, url: str) -> Any:
        with self._cache_lock:
            entry = self._cache.get(url)
            if entry is None:
                return None
            expires_at, data = entry
            if self._clock() >= expires_at:
                del self._cache[url]
                return None
            return copy.deepcopy(data)

    def _cache_put(self, url: str, data: Any) -> None:
        with self._cache_lock:
            self._cache.pop(url, None)
            self._cache[url] = (self._clock() + self.cache_ttl,
                                copy.deepcopy(data))
            while len(self._cache) > _MAX_CACHE_ENTRIES:
                self._cache.pop(next(iter(self._cache)))

    @staticmethod
    def _retry_after(headers: Any) -> Optional[float]:
        if not isinstance(headers, dict):
            return None
        for key, value in headers.items():
            if str(key).lower() == "retry-after":
                try:
                    return max(0.0, float(value))
                except (TypeError, ValueError):
                    return None  # HTTP-date form: fall back to default
        return None

    def _get(self, path: str, params: Optional[dict] = None, *,
             allow_404: bool = False) -> Any:
        """GET ws/2/<path>?fmt=json... -> parsed JSON (None on lookup 404)."""
        clean = {k: v for k, v in (params or {}).items() if v is not None}
        clean["fmt"] = "json"
        url = self.base_url + path + "?" + urllib.parse.urlencode(
            sorted(clean.items()))
        cached = self._cache_get(url)
        if cached is not None:
            return cached
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        with self._limiter.lock:
            cached = self._cache_get(url)  # another thread may have filled it
            if cached is not None:
                return cached
            attempt = 0
            while True:
                self._limiter.wait_turn()
                try:
                    result = self._fetch(url, headers)
                except MusicBrainzError:
                    raise
                except Exception as e:  # DNS, timeout, bad JSON, ...
                    raise MusicBrainzError(
                        f"MusicBrainz request failed ({path}): {e}") from e
                status, data, resp_headers = (list(result) + [None, None])[:3] \
                    if isinstance(result, tuple) else (None, None, None)
                if status == 503 and attempt < self.max_retries:
                    attempt += 1
                    wait = self._retry_after(resp_headers)
                    if wait is None:
                        wait = DEFAULT_MIN_INTERVAL_SECONDS
                    wait = min(wait, self.max_retry_after)
                    if wait > 0:
                        self._sleep(wait)
                    # wait_turn() on the next attempt tops this up to
                    # the 1.1s minimum spacing if Retry-After was shorter.
                    continue
                break
        if status == 404 and allow_404:
            return None
        if status is None or status >= 400 or not isinstance(data, dict):
            detail = data.get("error") if isinstance(data, dict) else None
            raise MusicBrainzError(
                f"MusicBrainz {path} returned HTTP {status}"
                + (f": {detail}" if detail else ""),
                status=status if isinstance(status, int) else None,
                retry_after=(min(self._retry_after(resp_headers),
                                 self.max_retry_after)
                             if status == 503
                             and self._retry_after(resp_headers) is not None
                             else None))
        self._cache_put(url, data)
        return data

    # ------------------------------ search --------------------------------- #
    def _search_raw(self, query: str, entity_type: str, limit: int) -> list:
        if entity_type not in _SEARCH_TYPES:
            raise ValueError(
                f"type must be one of {', '.join(SEARCH_TYPES)}")
        segment, list_key = _SEARCH_TYPES[entity_type]
        data = self._get(f"{segment}/",
                         {"query": query, "limit": max(1, min(25, limit))})
        results = data.get(list_key)
        return results if isinstance(results, list) else []

    def search(self, query: str, entity_type: str = "artist",
               limit: int = 10) -> list[dict]:
        """Normalized search results for artist|release|recording|release-group.

        ``query`` is passed to MusicBrainz as-is (Lucene syntax allowed).
        """
        normalize = _NORMALIZERS[entity_type] \
            if entity_type in _NORMALIZERS else None
        if normalize is None:
            raise ValueError(
                f"type must be one of {', '.join(SEARCH_TYPES)}")
        out = []
        for raw in self._search_raw(query, entity_type, limit):
            if entity_type == "artist":
                item = normalize_artist(raw, query_name=query)
            else:
                item = normalize(raw)
            if item:
                out.append(item)
        return out[:max(1, min(25, limit))]

    # ------------------------------ lookups -------------------------------- #
    def _lookup(self, entity_type: str, mbid: str, inc: str) -> Optional[dict]:
        segment = _SEARCH_TYPES[entity_type][0]
        data = self._get(f"{segment}/{urllib.parse.quote(mbid, safe='')}",
                         {"inc": inc}, allow_404=True)
        if data is None:
            return None
        if entity_type == "artist":
            # Direct MBID lookup: identity is explicit, so verified.
            return normalize_artist(data, verified=True)
        return _NORMALIZERS[entity_type](data)

    def get_artist(self, mbid: str) -> Optional[dict]:
        return self._lookup("artist", mbid, "aliases+genres+tags")

    def get_release(self, mbid: str) -> Optional[dict]:
        return self._lookup("release", mbid,
                            "artist-credits+genres+tags+release-groups")

    def get_recording(self, mbid: str) -> Optional[dict]:
        return self._lookup("recording", mbid,
                            "artist-credits+artist-rels+genres+tags")

    def get_release_group(self, mbid: str) -> Optional[dict]:
        return self._lookup("release-group", mbid,
                            "artist-credits+genres+tags")

    def artist_by_name(self, name: str) -> Optional[dict]:
        """Best-matching artist for a plain name, or None."""
        name = (name or "").strip()
        if not name:
            return None
        raw = self._search_raw(_field_query("artist", name), "artist", 10)
        best = self._best(raw, name, ("name",), aliases=True)
        return normalize_artist(best, query_name=name) if best else None

    # ------------------------------ enrich --------------------------------- #
    @staticmethod
    def _best(candidates: list, query: str, fields: tuple,
              *, artist: Optional[str] = None,
              aliases: bool = False) -> Optional[dict]:
        """Best candidate by upstream score + name/title similarity.

        Returns None when nothing is even a plausible match (primary
        similarity < 0.55), so enrich never invents a wrong entity.
        """
        best, best_rank, best_sim = None, -1.0, 0.0
        for raw in candidates or []:
            if not isinstance(raw, dict) or not raw.get("id"):
                continue
            names = [raw.get(f) for f in fields]
            if aliases:
                names += [a.get("name") for a in raw.get("aliases") or []
                          if isinstance(a, dict)]
            sim = max((name_similarity(query, n) for n in names if n),
                      default=0.0)
            rank = 0.6 * (_score(raw) or 0) + 40.0 * sim
            if artist:
                rank += 15.0 * name_similarity(
                    artist, _artist_credit(raw.get("artist-credit")))
            if rank > best_rank:
                best, best_rank, best_sim = raw, rank, sim
        return best if best_sim >= 0.55 else None

    def enrich(self, artist: Optional[str] = None,
               album: Optional[str] = None,
               track: Optional[str] = None) -> dict:
        """Best-effort metadata for an artist/album/track triple.

        Never raises for upstream failures: the failed sections stay
        None and ``error`` explains why. Raises ValueError only when
        none of artist/album/track is given.
        """
        artist = (artist or "").strip() or None
        album = (album or "").strip() or None
        track = (track or "").strip() or None
        if not (artist or album or track):
            raise ValueError("Provide at least one of artist, album, track")
        out: dict[str, Any] = {"source": "musicbrainz", "artist": None,
                               "release": None, "recording": None,
                               "error": None}
        errors: list[str] = []

        if artist:
            try:
                raw = self._search_raw(_field_query("artist", artist),
                                       "artist", 10)
                best = self._best(raw, artist, ("name",), aliases=True)
                if best:
                    out["artist"] = normalize_artist(best, query_name=artist)
            except Exception as e:
                errors.append(str(e))
        if album:
            try:
                query = _field_query("release", album)
                if artist:
                    query += " AND " + _field_query("artist", artist)
                raw = self._search_raw(query, "release", 10)
                best = self._best(raw, album, ("title",), artist=artist)
                if best:
                    out["release"] = normalize_release(best)
            except Exception as e:
                errors.append(str(e))
        if track:
            try:
                query = _field_query("recording", track)
                if artist:
                    query += " AND " + _field_query("artist", artist)
                if album:
                    query += " AND " + _field_query("release", album)
                raw = self._search_raw(query, "recording", 10)
                best = self._best(raw, track, ("title",), artist=artist)
                if best:
                    out["recording"] = normalize_recording(best)
            except Exception as e:
                errors.append(str(e))
        if errors:
            out["error"] = "; ".join(errors)[:500]
        return out


_default_client: Optional[MusicBrainzClient] = None
_default_lock = threading.Lock()


def default_musicbrainz_client() -> MusicBrainzClient:
    """Process-wide singleton so the cache + rate limiter are shared.

    MusicBrainz needs no key, so this is always configured.
    """
    global _default_client
    with _default_lock:
        if _default_client is None:
            _default_client = MusicBrainzClient()
        return _default_client
