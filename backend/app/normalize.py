"""Normalize ytmusicapi payloads into one consistent shape for app + web."""
from __future__ import annotations
from typing import Any

def _thumbs(item: dict) -> list[dict]:
    raw = item.get("thumbnails") or item.get("thumbnail") or []
    if isinstance(raw, dict):
        raw = raw.get("thumbnails", [])
    out = []
    for t in raw or []:
        if isinstance(t, dict) and t.get("url"):
            out.append({"url": t["url"], "width": t.get("width"), "height": t.get("height")})
    return out

def _artists(item: dict) -> list[dict]:
    raw = item.get("artists") or item.get("artist") or []
    if isinstance(raw, dict):
        raw = [raw]
    if isinstance(raw, str):
        return [{"id": None, "name": raw}]
    return [{"id": a.get("id") or a.get("channelId"), "name": a.get("name")}
            for a in raw if isinstance(a, dict) and a.get("name")]

def _album(item: dict) -> dict | None:
    a = item.get("album")
    if isinstance(a, dict) and (a.get("name") or a.get("id")):
        return {"id": a.get("id") or a.get("browseId"), "title": a.get("name") or a.get("title")}
    if isinstance(a, str) and a:
        return {"id": None, "title": a}
    return None

def _duration_seconds(item: dict) -> int | None:
    if isinstance(item.get("duration_seconds"), (int, float)):
        return int(item["duration_seconds"])
    d = item.get("duration")
    if isinstance(d, (int, float)):
        return int(d)
    if isinstance(d, str) and ":" in d:
        try:
            parts = [int(p) for p in d.split(":")]
            secs = 0
            for p in parts:
                secs = secs * 60 + p
            return secs
        except ValueError:
            return None
    return None

def normalize_song(item: dict) -> dict:
    artists = _artists(item)
    thumbs = _thumbs(item)
    secs = _duration_seconds(item)
    return {
        "type": "song",
        "id": item.get("videoId") or item.get("id"),
        "title": item.get("title") or item.get("name"),
        "artists": artists,
        "artist": ", ".join(a["name"] for a in artists) or None,
        "album": _album(item),
        "durationSeconds": secs,
        "durationMs": secs * 1000 if secs is not None else None,
        "thumbnails": thumbs,
        "thumbnailUrl": thumbs[-1]["url"] if thumbs else None,
        "isExplicit": bool(item.get("isExplicit", False)),
        "likeStatus": item.get("likeStatus"),
        "setVideoId": item.get("setVideoId"),
    }

def normalize_album(item: dict) -> dict:
    artists = _artists(item)
    thumbs = _thumbs(item)
    return {
        "type": "album",
        "id": item.get("browseId") or item.get("id") or item.get("playlistId"),
        "title": item.get("title") or item.get("name"),
        "artists": artists,
        "artist": ", ".join(a["name"] for a in artists) or None,
        "year": item.get("year"),
        "thumbnails": thumbs,
        "thumbnailUrl": thumbs[-1]["url"] if thumbs else None,
        "trackCount": item.get("trackCount") or (len(item["tracks"]) if item.get("tracks") else None),
        "tracks": [normalize_song(t) for t in item.get("tracks", [])] if item.get("tracks") else None,
    }

def normalize_artist(item: dict) -> dict:
    thumbs = _thumbs(item)
    return {
        "type": "artist",
        "id": item.get("browseId") or item.get("channelId") or item.get("id"),
        "title": item.get("artist") or item.get("name") or item.get("title"),
        "name": item.get("artist") or item.get("name") or item.get("title"),
        "subscribers": item.get("subscribers"),
        "thumbnails": thumbs,
        "thumbnailUrl": thumbs[-1]["url"] if thumbs else None,
    }

def normalize_playlist(item: dict, *, with_tracks: bool = False) -> dict:
    thumbs = _thumbs(item)
    author = item.get("author") or item.get("artists")
    if isinstance(author, list):
        author_name = ", ".join(a.get("name", "") for a in author if isinstance(a, dict)) or None
    elif isinstance(author, dict):
        author_name = author.get("name")
    else:
        author_name = author
    out = {
        "type": "playlist",
        "id": item.get("playlistId") or item.get("id") or item.get("browseId"),
        "title": item.get("title") or item.get("name"),
        "description": item.get("description"),
        "author": author_name,
        "privacy": item.get("privacy"),
        "trackCount": item.get("trackCount") or item.get("count")
            or (len(item["tracks"]) if item.get("tracks") else None),
        "thumbnails": thumbs,
        "thumbnailUrl": thumbs[-1]["url"] if thumbs else None,
        "likeStatus": item.get("likeStatus"),
    }
    if with_tracks or item.get("tracks") is not None:
        out["tracks"] = [normalize_song(t) for t in item.get("tracks", [])]
    return out

def normalize_search_result(item: dict) -> dict:
    kind = (item.get("resultType") or item.get("type") or "").lower()
    if kind in ("song", "video"):
        return normalize_song(item)
    if kind == "album":
        return normalize_album(item)
    if kind == "artist":
        return normalize_artist(item)
    if kind in ("playlist", "community_playlist", "featured_playlist"):
        return normalize_playlist(item)
    # Infer from ids present
    if item.get("videoId"):
        return normalize_song(item)
    if item.get("playlistId"):
        return normalize_playlist(item)
    if item.get("browseId", "").startswith("MPRE"):
        return normalize_album(item)
    if item.get("browseId"):
        return normalize_artist(item)
    return {"type": kind or "unknown", "id": item.get("id"),
            "title": item.get("title") or item.get("name"), "raw": item}
