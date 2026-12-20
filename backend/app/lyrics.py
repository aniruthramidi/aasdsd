"""Lyrics helpers: normalize ytmusicapi lyrics + LRCLIB fallback.

YouTube Music lyrics come from ``get_watch_playlist`` (lyrics browseId) then
``get_lyrics(browseId, timestamps=True)``. When YT has none, fall back to the
public LRCLIB API (https://lrclib.net/docs) searched by title/artist. LRCLIB
needs no key; we send an identifying User-Agent and a short timeout, and any
failure simply means "unavailable" rather than an error.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

LRCLIB_BASE = "https://lrclib.net/api"
_USER_AGENT = "Tunely backend (lyrics lookup)"
_LRC_TIME = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")


def parse_lrc(text: str) -> list[dict]:
    """Parse synced LRC text into [{timeMs, text}], sorted by time."""
    lines: list[dict] = []
    for raw in (text or "").splitlines():
        stamps = list(_LRC_TIME.finditer(raw))
        if not stamps:
            continue
        lyric = _LRC_TIME.sub("", raw).strip()
        for m in stamps:
            minutes, seconds = int(m.group(1)), int(m.group(2))
            frac = (m.group(3) or "0").ljust(3, "0")[:3]
            lines.append({"timeMs": (minutes * 60 + seconds) * 1000 + int(frac),
                          "text": lyric})
    lines.sort(key=lambda line: line["timeMs"])
    return lines


def _line_time_ms(line: Any) -> Optional[int]:
    for attr in ("start_time", "startTime", "timeMs", "start_time_ms"):
        value = line.get(attr) if isinstance(line, dict) else getattr(line, attr, None)
        if isinstance(value, (int, float)):
            return int(value)
    return None


def normalize_yt_lyrics(raw: Any) -> Optional[dict]:
    """ytmusicapi Lyrics/TimedLyrics (or plain dict) -> API shape, or None."""
    if raw is None:
        return None
    lyrics = raw.get("lyrics") if isinstance(raw, dict) else getattr(raw, "lyrics", None)
    source = raw.get("source") if isinstance(raw, dict) else getattr(raw, "source", None)
    if isinstance(lyrics, list):  # timed lines
        lines = []
        for line in lyrics:
            text = line.get("text") if isinstance(line, dict) else getattr(line, "text", None)
            time_ms = _line_time_ms(line)
            if text is None or time_ms is None:
                continue
            entry = {"timeMs": time_ms, "text": text}
            end = line.get("end_time") if isinstance(line, dict) else getattr(line, "end_time", None)
            if isinstance(end, (int, float)):
                entry["endTimeMs"] = int(end)
            lines.append(entry)
        if not lines:
            return None
        lines.sort(key=lambda line: line["timeMs"])
        return {"available": True, "synced": True,
                "lyrics": "\n".join(line["text"] for line in lines),
                "lines": lines, "source": source or "YouTube Music"}
    if isinstance(lyrics, str) and lyrics.strip():
        return {"available": True, "synced": False, "lyrics": lyrics,
                "lines": [], "source": source or "YouTube Music"}
    return None


def normalize_lrclib_record(record: dict) -> Optional[dict]:
    if not isinstance(record, dict) or record.get("instrumental"):
        return None
    lines = parse_lrc(record.get("syncedLyrics") or "")
    plain = (record.get("plainLyrics") or "").strip()
    if lines:
        return {"available": True, "synced": True,
                "lyrics": plain or "\n".join(line["text"] for line in lines),
                "lines": lines, "source": "LRCLIB"}
    if plain:
        return {"available": True, "synced": False, "lyrics": plain,
                "lines": [], "source": "LRCLIB"}
    return None


def _norm_text(value: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (value or "").lower()).strip()


def select_lrclib_result(results: list, title: str, artist: Optional[str],
                         duration_seconds: Optional[int] = None) -> Optional[dict]:
    """Pick the best LRCLIB search hit: title/artist match, synced, duration."""
    best, best_score = None, -1
    for record in results or []:
        normalized = normalize_lrclib_record(record)
        if not normalized:
            continue
        score = 0
        if _norm_text(record.get("trackName")) == _norm_text(title):
            score += 4
        elif _norm_text(title) and _norm_text(title) in _norm_text(record.get("trackName")):
            score += 2
        if artist and _norm_text(record.get("artistName")) == _norm_text(artist):
            score += 4
        elif artist and _norm_text(artist) in _norm_text(record.get("artistName")):
            score += 2
        if normalized["synced"]:
            score += 2
        rec_duration = record.get("duration")
        if duration_seconds and isinstance(rec_duration, (int, float)):
            diff = abs(rec_duration - duration_seconds)
            if diff <= 2:
                score += 2
            elif diff > 15:
                score -= 3
        if score > best_score:
            best, best_score = normalized, score
    return best


def _lrclib_get(path: str, params: dict) -> Any:
    url = f"{LRCLIB_BASE}{path}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT,
                                                    "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def fetch_lrclib(title: str, artist: Optional[str] = None,
                 album: Optional[str] = None,
                 duration_seconds: Optional[int] = None) -> Optional[dict]:
    """LRCLIB fallback by title/artist. Returns normalized lyrics or None."""
    if not title:
        return None
    # Exact lookup needs album + duration; otherwise search and rank.
    if artist and album and duration_seconds:
        record = _lrclib_get("/get", {"track_name": title, "artist_name": artist,
                                      "album_name": album, "duration": duration_seconds})
        normalized = normalize_lrclib_record(record) if record else None
        if normalized:
            return normalized
    params = {"track_name": title}
    if artist:
        params["artist_name"] = artist
    results = _lrclib_get("/search", params)
    if isinstance(results, list):
        return select_lrclib_result(results, title, artist, duration_seconds)
    return None
