"""Verome-API client (primary public music source).

Talks to a Verome-API instance (https://github.com/Kirazul/Verome-API,
default https://verome-api.deno.dev, override with VEROME_API_URL;
set it to ``off``/``none``/empty to disable and use ytmusicapi only)
and normalizes its payloads into the same shapes the rest of the
backend already returns (see ``app/normalize.py``).

Response shapes below were taken from the Verome-API source
(routes/search|content|discover|info.ts, services/entities|discovery|
lyrics|ytmusic*.ts) because the live host was unreachable from the
dev environment; parsing is defensive about missing/renamed fields.

Only metadata endpoints are used. ``/api/stream`` and ``/api/proxy``
are never called (hard-blocked in ``_get``).
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

from .lyrics import parse_lrc
from .normalize import (normalize_album, normalize_artist, normalize_playlist,
                        normalize_song)

DEFAULT_VEROME_API_URL = "https://verome-api.deno.dev"
_USER_AGENT = "Tunely backend (Verome client)"

# Country code -> name that reads well in Verome's trending/top search
# queries ("<country>n music" upstream, e.g. India -> "Indian music").
_COUNTRY_NAMES = {
    "IN": "India", "US": "America", "GB": "Britain", "UK": "Britain",
    "CA": "Canada", "AU": "Australia", "PK": "Pakistan", "BD": "Bangladesh",
    "LK": "Sri Lanka", "NP": "Nepal", "KR": "Korea", "JP": "Japan",
    "BR": "Brazil", "MX": "Mexico", "DE": "Germany", "FR": "France",
    "ES": "Spain", "IT": "Italy", "NG": "Nigeria", "ZA": "South Africa",
    "AE": "Arabia", "ID": "Indonesia", "PH": "Philippines", "TR": "Turkey",
    "ZZ": "America",  # upstream has no global trending; US catalogue
}


class VeromeError(RuntimeError):
    """Verome unreachable / error payload / unusable response."""


def verome_base_url() -> Optional[str]:
    """Configured base URL, or None when Verome is disabled."""
    raw = os.getenv("VEROME_API_URL", DEFAULT_VEROME_API_URL).strip()
    if raw.lower() in ("", "off", "none", "disabled"):
        return None
    return raw.rstrip("/")


def country_name(country: Optional[str]) -> str:
    code = (country or "US").strip()
    return _COUNTRY_NAMES.get(code.upper(), code)


# --------------------------------------------------------------------------- #
# Normalization helpers (Verome field names -> existing API shapes)
# --------------------------------------------------------------------------- #
def _thumbs(item: dict) -> list[dict]:
    raw = item.get("thumbnails") or item.get("thumbnail") or item.get("image")
    if isinstance(raw, str):
        return [{"url": raw, "width": None, "height": None}] if raw else []
    if isinstance(raw, dict):
        raw = raw.get("thumbnails") or ([raw] if raw.get("url") else [])
    return [{"url": t["url"], "width": t.get("width"), "height": t.get("height")}
            for t in raw or [] if isinstance(t, dict) and t.get("url")]


def _artists(item: dict) -> list[dict]:
    raw = item.get("artists")
    if isinstance(raw, list) and raw:
        out = [{"id": a.get("id") or a.get("browseId"), "name": a.get("name")}
               for a in raw if isinstance(a, dict) and a.get("name")]
        if out:
            return out
    name = item.get("artist") or item.get("author")
    if isinstance(name, dict):
        name = name.get("name")
    artist_id = None
    if isinstance(item.get("artist"), dict):
        artist_id = item["artist"].get("browseId") or item["artist"].get("id")
    return [{"id": artist_id, "name": name}] if name else []


def _song(item: Any, *, album: Optional[dict] = None,
          artists: Optional[list] = None,
          thumbnail: Optional[str] = None) -> Optional[dict]:
    if not isinstance(item, dict):
        return None
    video_id = item.get("videoId") or item.get("id")
    title = item.get("title") or item.get("name")
    if not video_id or not title:
        return None
    raw_album = item.get("album")
    if album is None and isinstance(raw_album, dict):
        album = {"id": raw_album.get("id") or raw_album.get("browseId"),
                 "title": raw_album.get("title") or raw_album.get("name")}
    duration = item.get("duration", item.get("lengthSeconds"))
    if isinstance(duration, str) and duration.isdigit():
        duration = int(duration)
    thumbs = _thumbs(item) or (
        [{"url": thumbnail, "width": None, "height": None}] if thumbnail else [])
    song = normalize_song({
        "videoId": video_id, "title": title,
        "artists": artists or _artists(item),
        "album": album, "duration": duration, "thumbnails": thumbs,
        "isExplicit": item.get("isExplicit", False),
    })
    if item.get("fallbackVideoId"):
        song["fallbackVideoId"] = item["fallbackVideoId"]
    return song


def _album(item: Any, *, artists: Optional[list] = None) -> Optional[dict]:
    if not isinstance(item, dict):
        return None
    album_id = item.get("browseId") or item.get("id") or item.get("playlistId")
    title = item.get("title") or item.get("name")
    if not album_id or not title:
        return None
    year = item.get("year")
    if not year and item.get("subtitle"):
        import re
        match = re.search(r"\d{4}", str(item["subtitle"]))
        year = match.group(0) if match else None
    return normalize_album({
        "browseId": album_id, "title": title, "year": year,
        "artists": artists or _artists(item), "thumbnails": _thumbs(item),
        "trackCount": item.get("trackCount"),
        "tracks": [],  # filled by caller for album detail; [] -> None below
    }) | {"tracks": None}


def _artist(item: Any) -> Optional[dict]:
    if not isinstance(item, dict):
        return None
    name = item.get("name") or item.get("title") or item.get("artist")
    if not name:
        return None
    out = normalize_artist({
        "browseId": item.get("browseId") or item.get("id"),
        "name": name, "subscribers": item.get("subscribers"),
        "thumbnails": _thumbs(item),
    })
    return out


def _playlist(item: Any) -> Optional[dict]:
    if not isinstance(item, dict):
        return None
    playlist_id = item.get("playlistId") or item.get("browseId") or item.get("id")
    if isinstance(playlist_id, str):
        playlist_id = playlist_id[2:] if playlist_id.startswith("VL") else playlist_id
    title = item.get("title") or item.get("name")
    if not playlist_id or not title:
        return None
    return normalize_playlist({
        "playlistId": playlist_id, "title": title,
        "author": item.get("author") or item.get("artist"),
        "description": item.get("description"),
        "trackCount": item.get("trackCount") or item.get("count"),
        "thumbnails": _thumbs(item),
    })


def normalize_verome_item(item: Any, filter: Optional[str] = None) -> Optional[dict]:
    """One Verome search/charts item -> normalized song/album/artist/playlist.

    Verome's own ``resultType`` is unreliable (anything with a browseId
    that is not a UC artist is labelled "album", playlists included), so
    infer from the requested filter and id prefixes first.
    """
    if not isinstance(item, dict):
        return None
    browse_id = item.get("browseId") or ""
    kind = (item.get("resultType") or item.get("type") or "").lower()
    if filter == "albums" or browse_id.startswith("MPRE"):
        return _album(item)
    if filter == "artists" or browse_id.startswith("UC"):
        return _artist(item)
    if filter == "playlists" or item.get("playlistId") \
            or browse_id.startswith(("VL", "PL")):
        return _playlist(item)
    if item.get("videoId") or kind in ("song", "video"):
        return _song(item)
    if kind == "album":
        return _album(item)
    if kind == "artist":
        return _artist(item)
    if kind in ("playlist", "community_playlist", "featured_playlist"):
        return _playlist(item)
    return None


def _tracks(items: Any, **kw: Any) -> list[dict]:
    return [s for s in (_song(t, **kw) for t in items or []) if s]


# --------------------------------------------------------------------------- #
# Client
# --------------------------------------------------------------------------- #
class VeromeClient:
    """Sync client; ``fetch`` is injectable for tests.

    ``fetch(url) -> (status, parsed_json)``; the default uses urllib.
    """

    def __init__(self, base_url: Optional[str] = None, *,
                 timeout: Optional[float] = None,
                 fetch: Optional[Callable[[str], tuple[int, Any]]] = None):
        self.base_url = (base_url or verome_base_url() or "").rstrip("/")
        if not self.base_url:
            raise VeromeError("Verome disabled (VEROME_API_URL unset/off)")
        if timeout is None:
            try:
                timeout = float(os.getenv("VEROME_TIMEOUT_SECONDS", "6"))
            except ValueError:
                timeout = 6.0
        self.timeout = timeout
        self._fetch = fetch or self._urllib_fetch

    def _urllib_fetch(self, url: str) -> tuple[int, Any]:
        request = urllib.request.Request(
            url, headers={"User-Agent": _USER_AGENT, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read().decode("utf-8"))
            except Exception:
                return e.code, None

    def _get(self, path: str, params: Optional[dict] = None) -> Any:
        if path.startswith(("/api/stream", "/api/proxy")):
            raise VeromeError(f"refusing to call {path}")
        clean = {k: v for k, v in (params or {}).items() if v is not None}
        url = f"{self.base_url}{path}"
        if clean:
            url += "?" + urllib.parse.urlencode(clean)
        try:
            status, data = self._fetch(url)
        except VeromeError:
            raise
        except Exception as e:  # DNS, closed connection, timeout, bad JSON
            raise VeromeError(f"Verome request failed ({path}): {e}") from e
        if status >= 400 or data is None:
            raise VeromeError(f"Verome {path} returned HTTP {status}")
        if isinstance(data, dict) and (data.get("success") is False or data.get("error")):
            raise VeromeError(f"Verome {path}: {data.get('error') or 'unsuccessful'}")
        return data

    # ------------------------------ endpoints ------------------------------ #
    def search(self, q: str, filter: Optional[str] = None,
               limit: int = 20) -> list[dict]:
        # fallback=0: skip Verome's per-song YouTube fallback-id lookups
        # (slow, and playback ids are the app's embed concern).
        data = self._get("/api/search",
                         {"q": q, "filter": filter, "fallback": "0"})
        items = data.get("results") if isinstance(data, dict) else data
        out = [n for n in (normalize_verome_item(i, filter) for i in items or []) if n]
        if not out:
            raise VeromeError("Verome search returned no usable results")
        return out[:limit]

    def song(self, video_id: str) -> dict:
        data = self._get(f"/api/songs/{urllib.parse.quote(video_id, safe='')}")
        raw = data.get("song") or {}
        artist = data.get("artist") or {}
        album = data.get("album") or {}
        song = _song({**raw, "videoId": raw.get("videoId") or video_id},
                     artists=[{"id": artist.get("browseId"),
                               "name": artist.get("name")}] if artist.get("name") else None,
                     album={"id": album.get("browseId"), "title": album.get("title")}
                     if album.get("browseId") else None)
        if not song:
            raise VeromeError("Verome song payload unusable")
        song["viewCount"] = raw.get("viewCount")
        return song

    def album(self, browse_id: str) -> dict:
        data = self._get(f"/api/albums/{urllib.parse.quote(browse_id, safe='')}")
        raw = data.get("album") or {}
        artist = data.get("artist") or {}
        artists = ([{"id": artist.get("browseId"), "name": artist["name"]}]
                   if artist.get("name") else None)
        album = _album({**raw, "browseId": raw.get("browseId") or browse_id},
                       artists=artists)
        if not album:
            raise VeromeError("Verome album payload unusable")
        album["tracks"] = _tracks(
            data.get("tracks"), artists=artists or album["artists"],
            album={"id": album["id"], "title": album["title"]},
            thumbnail=album["thumbnailUrl"])
        album["trackCount"] = raw.get("trackCount") or len(album["tracks"]) or None
        return album

    def artist(self, browse_id: str) -> dict:
        data = self._get(f"/api/artists/{urllib.parse.quote(browse_id, safe='')}")
        raw = data.get("artist") or {}
        out = _artist({**raw, "browseId": raw.get("browseId") or browse_id})
        if not out:
            raise VeromeError("Verome artist payload unusable")
        out["description"] = raw.get("description")
        me = [{"id": out["id"], "name": out["name"]}]
        out["topSongs"] = _tracks(data.get("topSongs"), artists=me)
        out["albums"] = [a for a in (_album(x, artists=me)
                                     for x in data.get("albums") or []) if a]
        out["singles"] = [a for a in (_album(x, artists=me)
                                      for x in data.get("singles") or []) if a]
        return out

    def playlist(self, playlist_id: str, limit: int = 100) -> dict:
        data = self._get(
            f"/api/playlists/{urllib.parse.quote(playlist_id, safe='')}")
        out = _playlist({**data, "playlistId": data.get("playlistId") or playlist_id})
        if not out:
            raise VeromeError("Verome playlist payload unusable")
        out["tracks"] = _tracks(data.get("tracks"))[:limit]
        out["trackCount"] = data.get("trackCount") or len(out["tracks"]) or None
        return out

    def charts(self, country: str = "ZZ") -> dict:
        data = self._get("/api/charts", {"country": country})
        sections = []
        for section in data if isinstance(data, list) else []:
            if not isinstance(section, dict):
                continue
            items = [n for n in (normalize_verome_item(i)
                                 for i in section.get("items") or []) if n]
            if items:
                sections.append({"title": section.get("title"), "items": items})
        if not sections:
            raise VeromeError("Verome charts returned no usable sections")
        tracks = [i for s in sections for i in s["items"] if i["type"] == "song"]
        return {"country": country, "source": "verome",
                "sections": sections, "tracks": tracks}

    def trending(self, country: str = "IN", limit: int = 20) -> dict:
        data = self._get("/api/trending", {"country": country_name(country)})
        tracks = _tracks(data.get("tracks"))[:limit]
        if not tracks:
            raise VeromeError("Verome trending returned no tracks")
        return {"country": country, "playlistId": None, "tracks": tracks,
                "source": "verome"}

    def radio(self, video_id: str, limit: int = 25) -> dict:
        data = self._get("/api/radio", {"videoId": video_id})
        tracks = _tracks(data.get("tracks"))[:limit]
        if not tracks:
            raise VeromeError("Verome radio returned no tracks")
        return {"seedVideoId": video_id, "tracks": tracks, "source": "verome"}

    def related(self, video_id: str, limit: int = 20) -> dict:
        data = self._get(f"/api/related/{urllib.parse.quote(video_id, safe='')}")
        items = data.get("data") if isinstance(data, dict) else data
        tracks = _tracks(items)[:limit]
        if not tracks:
            raise VeromeError("Verome related returned no tracks")
        return {"seedVideoId": video_id, "tracks": tracks, "source": "verome"}

    def top_artists(self, country: Optional[str] = None,
                    limit: int = 20) -> dict:
        data = self._get("/api/top/artists",
                         {"country": country_name(country) if country else None,
                          "limit": limit})
        artists = [a for a in (_artist(x) for x in data.get("artists") or []) if a]
        if not artists:
            raise VeromeError("Verome top artists returned none")
        return {"country": country, "artists": artists[:limit], "source": "verome"}

    def top_tracks(self, country: Optional[str] = None,
                   limit: int = 20) -> dict:
        data = self._get("/api/top/tracks",
                         {"country": country_name(country) if country else None,
                          "limit": limit})
        tracks = _tracks(data.get("tracks"))[:limit]
        if not tracks:
            raise VeromeError("Verome top tracks returned none")
        return {"country": country, "tracks": tracks, "source": "verome"}

    def lyrics(self, title: str, artist: str,
               duration_seconds: Optional[int] = None) -> Optional[dict]:
        """Normalized lyrics dict (existing shape) or None when not found.

        Failures (incl. Verome's success:false "not found") raise
        VeromeError so the caller moves down the fallback chain.
        """
        data = self._get("/api/lyrics", {"title": title, "artist": artist,
                                         "duration": duration_seconds})
        lines = parse_lrc(data.get("syncedLyrics") or "")
        plain = (data.get("plainLyrics") or "").strip()
        if lines:
            return {"available": True, "synced": True,
                    "lyrics": plain or "\n".join(l["text"] for l in lines),
                    "lines": lines, "source": "Verome"}
        if plain:
            return {"available": True, "synced": False, "lyrics": plain,
                    "lines": [], "source": "Verome"}
        return None


def default_verome_client() -> Optional[VeromeClient]:
    """None when disabled via VEROME_API_URL=off/none/empty."""
    if verome_base_url() is None:
        return None
    return VeromeClient()
