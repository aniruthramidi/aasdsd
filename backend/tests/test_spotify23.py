"""Spotify23 RapidAPI client: metadata/search/lyrics only, all mocked.

Payloads mirror the two shapes Spotify23 returns: data-wrapped
search items (albumOfTrack/coverArt/artists.items[].profile) and
classic Spotify objects from /tracks/, /albums/, /artists/, plus
/track_lyrics/ lines[].words/startTimeMs.
"""
import os, sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
for var in ("RAPIDAPI_KEY", "SPOTIFY23_RAPIDAPI_KEY"):
    os.environ.pop(var, None)

import pytest

from app.spotify23 import (
    Spotify23BlockedPath, Spotify23Client, Spotify23Error,
    Spotify23NotConfigured, normalize_lyrics, spotify23_configured,
)

SEARCH_TRACK = {"data": {
    "id": "track1", "uri": "spotify:track:track1", "name": "Search Song",
    "duration": {"totalMilliseconds": 225000},
    "contentRating": {"label": "EXPLICIT"},
    "albumOfTrack": {"id": "album1", "uri": "spotify:album:album1",
                     "name": "Search Album",
                     "coverArt": {"sources": [
                         {"url": "https://img/small.jpg", "width": 64,
                          "height": 64},
                         {"url": "https://img/big.jpg", "width": 640,
                          "height": 640}]}},
    "artists": {"items": [
        {"uri": "spotify:artist:artist1",
         "profile": {"name": "Artist One"}}]},
}}

CLASSIC_TRACK = {
    "id": "track1", "uri": "spotify:track:track1", "name": "Search Song",
    "duration_ms": 225000, "explicit": False, "popularity": 81,
    "track_number": 3,
    "artists": [{"id": "artist1", "name": "Artist One"}],
    "album": {"id": "album1", "name": "Search Album",
              "images": [{"url": "https://img/big.jpg", "width": 640,
                          "height": 640}]},
    "external_urls": {"spotify": "https://open.spotify.com/track/track1"},
}


class FakeFetch:
    """fetch(url, headers) -> (status, json); records every call."""

    def __init__(self, fail_status=None):
        self.calls = []  # [(url, headers)]
        self.fail_status = fail_status

    @property
    def urls(self):
        return [url for url, _ in self.calls]

    def __call__(self, url, headers):
        self.calls.append((url, headers))
        if self.fail_status:
            return self.fail_status, {"message": "quota exceeded"}
        parsed = urlparse(url)
        params = parse_qs(parsed.query)
        if parsed.path == "/search/":
            entity = params["type"][0]
            if entity == "tracks":
                return 200, {"tracks": {"total": 1, "items": [SEARCH_TRACK]}}
            if entity == "albums":
                return 200, {"albums": {"items": [{"data": {
                    "uri": "spotify:album:album1", "name": "Search Album",
                    "date": {"year": 2024},
                    "coverArt": {"sources": [
                        {"url": "https://img/a.jpg", "width": 300}]},
                    "artists": {"items": [
                        {"uri": "spotify:artist:artist1",
                         "profile": {"name": "Artist One"}}]}}}]}}
            if entity == "artists":
                return 200, {"artists": {"items": [{"data": {
                    "uri": "spotify:artist:artist1",
                    "profile": {"name": "Artist One"},
                    "visuals": {"avatarImage": {"sources": [
                        {"url": "https://img/u.jpg", "width": 320}]}}}}]}}
            if entity == "playlists":
                return 200, {"playlists": {"items": [{
                    "id": "playlist1", "name": "Mix", "description": "d",
                    "owner": {"display_name": "Someone"},
                    "tracks": {"total": 12},
                    "images": [{"url": "https://img/p.jpg", "width": 300}],
                }]}}
        if parsed.path == "/tracks/":
            assert params["ids"] == ["track1"]
            return 200, {"tracks": [CLASSIC_TRACK]}
        if parsed.path == "/albums/":
            assert params["ids"] == ["album1"]
            return 200, {"albums": [{
                "id": "album1", "name": "Search Album",
                "album_type": "album", "release_date": "2024-02-03",
                "total_tracks": 1, "genres": ["pop"], "label": "Label",
                "artists": [{"id": "artist1", "name": "Artist One"}],
                "images": [{"url": "https://img/a.jpg", "width": 640}],
                "tracks": {"items": [CLASSIC_TRACK]}}]}
        if parsed.path == "/artists/":
            assert params["ids"] == ["artist1"]
            return 200, {"artists": [{
                "id": "artist1", "name": "Artist One",
                "genres": ["pop"], "popularity": 90,
                "followers": {"total": 1234567},
                "images": [{"url": "https://img/u.jpg", "width": 640}]}]}
        if parsed.path == "/track_lyrics/":
            if params["id"] == ["missing"]:
                return 404, {"message": "not found"}
            assert params["id"] == ["track1"]
            return 200, {"lyrics": {"syncType": "LINE_SYNCED", "lines": [
                {"startTimeMs": "3000", "words": "second line",
                 "endTimeMs": "5000"},
                {"startTimeMs": "1000", "words": "first line"},
                {"startTimeMs": "2000", "words": "  "},
            ]}}
        raise AssertionError(f"unexpected Spotify23 URL {url}")


@pytest.fixture(autouse=True)
def no_env_key(monkeypatch):
    monkeypatch.delenv("RAPIDAPI_KEY", raising=False)
    monkeypatch.delenv("SPOTIFY23_RAPIDAPI_KEY", raising=False)


def make_client(fetch=None, **kwargs):
    return Spotify23Client("test-key", fetch=fetch or FakeFetch(), **kwargs)


# --------------------------- not configured ------------------------------ #
def test_not_configured_status_and_no_call():
    fetch = FakeFetch()
    client = Spotify23Client(fetch=fetch)  # key from env: absent
    assert spotify23_configured() is False
    assert client.configured is False
    status = client.status()
    assert status["configured"] is False and status["available"] is False
    assert status["source"] == "spotify23"
    assert status["host"] == "spotify23.p.rapidapi.com"
    assert "RAPIDAPI_KEY" in status["reason"]
    for call in (lambda: client.search("x"),
                 lambda: client.track("track1"),
                 lambda: client.album("album1"),
                 lambda: client.artist("artist1"),
                 lambda: client.lyrics("track1")):
        with pytest.raises(Spotify23NotConfigured):
            call()
    assert fetch.calls == []  # nothing was ever called


def test_env_key_aliases(monkeypatch):
    monkeypatch.setenv("SPOTIFY23_RAPIDAPI_KEY", "alias-key")
    assert spotify23_configured() is True
    fetch = FakeFetch()
    Spotify23Client(fetch=fetch).search("x")
    assert fetch.calls[0][1]["X-RapidAPI-Key"] == "alias-key"
    monkeypatch.setenv("RAPIDAPI_KEY", "primary-key")
    fetch2 = FakeFetch()
    Spotify23Client(fetch=fetch2).search("x")
    assert fetch2.calls[0][1]["X-RapidAPI-Key"] == "primary-key"


# ------------------------------- search ---------------------------------- #
def test_search_headers_url_and_track_normalization():
    fetch = FakeFetch()
    client = make_client(fetch)
    assert client.status()["configured"] is True
    out = client.search("search song", type="tracks", limit=5)
    url, headers = fetch.calls[0]
    parsed = urlparse(url)
    assert parsed.scheme == "https"
    assert parsed.netloc == "spotify23.p.rapidapi.com"
    assert parsed.path == "/search/"
    assert parse_qs(parsed.query) == {
        "q": ["search song"], "type": ["tracks"],
        "offset": ["0"], "limit": ["5"]}
    assert headers["X-RapidAPI-Key"] == "test-key"
    assert headers["X-RapidAPI-Host"] == "spotify23.p.rapidapi.com"

    assert out["source"] == "spotify23" and out["type"] == "tracks"
    assert out["query"] == "search song" and out["total"] == 1
    track = out["results"][0]
    assert track["id"] == "track1" and track["title"] == "Search Song"
    assert track["artists"] == [{"id": "artist1", "name": "Artist One"}]
    assert track["artist"] == "Artist One"
    assert track["album"] == {"id": "album1", "title": "Search Album"}
    assert track["durationMs"] == 225000 and track["durationSeconds"] == 225
    assert track["isExplicit"] is True
    assert track["thumbnailUrl"] == "https://img/big.jpg"  # widest source


def test_search_albums_artists_playlists_normalized():
    client = make_client()
    album = client.search("x", type="albums")["results"][0]
    assert album["id"] == "album1" and album["title"] == "Search Album"
    assert album["year"] == "2024" and album["artist"] == "Artist One"
    assert album["thumbnailUrl"] == "https://img/a.jpg"

    artist = client.search("x", type="artist")["results"][0]  # alias
    assert artist["id"] == "artist1" and artist["name"] == "Artist One"
    assert artist["thumbnailUrl"] == "https://img/u.jpg"

    playlist = client.search("x", type="playlists")["results"][0]
    assert playlist["id"] == "playlist1" and playlist["title"] == "Mix"
    assert playlist["owner"] == "Someone" and playlist["trackCount"] == 12


def test_search_invalid_type_and_empty_query_no_call():
    fetch = FakeFetch()
    client = make_client(fetch)
    with pytest.raises(ValueError):
        client.search("x", type="episodes")
    with pytest.raises(ValueError):
        client.search("  ")
    assert fetch.calls == []


# ------------------------------ lookups ---------------------------------- #
def test_track_album_artist_lookups():
    fetch = FakeFetch()
    client = make_client(fetch)
    track = client.track("spotify:track:track1")  # URI cleaned to bare id
    assert track["title"] == "Search Song" and track["durationMs"] == 225000
    assert track["popularity"] == 81 and track["isExplicit"] is False
    assert track["spotifyUrl"] == "https://open.spotify.com/track/track1"
    assert urlparse(fetch.urls[0]).path == "/tracks/"

    album = client.album("album1")
    assert album["releaseDate"] == "2024-02-03" and album["year"] == "2024"
    assert album["totalTracks"] == 1 and album["label"] == "Label"
    assert album["tracks"][0]["id"] == "track1"
    assert album["tracks"][0]["album"] == {
        "id": "album1", "title": "Search Album"}

    artist = client.artist("artist1")
    assert artist["name"] == "Artist One" and artist["genres"] == ["pop"]
    assert artist["followers"] == 1234567 and artist["popularity"] == 90
    assert [urlparse(u).path for u in fetch.urls] == [
        "/tracks/", "/albums/", "/artists/"]


# ------------------------------- lyrics ---------------------------------- #
def test_lyrics_normalization():
    fetch = FakeFetch()
    client = make_client(fetch)
    out = client.lyrics("track1")
    assert urlparse(fetch.urls[0]).path == "/track_lyrics/"
    assert parse_qs(urlparse(fetch.urls[0]).query) == {"id": ["track1"]}
    assert out["available"] is True and out["synced"] is True
    assert out["source"] == "spotify23" and out["trackId"] == "track1"
    assert out["lines"] == [{"startMs": 1000, "text": "first line"},
                            {"startMs": 3000, "text": "second line"}]
    assert out["lyrics"] == "first line\nsecond line"


def test_lyrics_unavailable_and_variant_shapes():
    client = make_client()
    missing = client.lyrics("missing")  # upstream 404 -> unavailable dict
    assert missing == {"available": False, "synced": False, "lines": [],
                       "lyrics": "", "source": "spotify23",
                       "trackId": "missing"}
    # lines[].text/startMs variant + plain-string variant.
    variant = normalize_lyrics({"lines": [
        {"text": "hello", "startMs": 500}]}, track_id="t")
    assert variant["lines"] == [{"startMs": 500, "text": "hello"}]
    plain = normalize_lyrics({"lyrics": "one\ntwo"})
    assert plain["available"] is True and plain["synced"] is False
    assert plain["lines"] == [{"startMs": None, "text": "one"},
                              {"startMs": None, "text": "two"}]
    assert normalize_lyrics(None)["available"] is False
    assert normalize_lyrics({"lyrics": {"lines": []}})["available"] is False


# --------------------------- blocked paths ------------------------------- #
@pytest.mark.parametrize("path", [
    "/download_track/", "/tracks/download/", "/stream/",
    "/track_stream/", "/mp3/", "/get_mp3/", "/DOWNLOAD/",
    "/recommendations/",  # outside the allow-list, also refused
])
def test_blocked_path_guard_no_call(path):
    fetch = FakeFetch()
    client = make_client(fetch)
    with pytest.raises(Spotify23BlockedPath):
        client._get(path, {"id": "track1"})
    assert fetch.calls == []


def test_no_download_or_stream_urls_ever_requested():
    fetch = FakeFetch()
    client = make_client(fetch)
    client.search("x")
    client.track("track1")
    client.lyrics("track1")
    assert all("download" not in u and "stream" not in u
               and "mp3" not in u for u in fetch.urls)


# -------------------------------- cache ---------------------------------- #
def test_cache_hits_and_ttl_expiry():
    now = [1000.0]
    fetch = FakeFetch()
    client = make_client(fetch, clock=lambda: now[0], cache_ttl=60)
    first = client.search("x")
    second = client.search("x")
    assert first == second and len(fetch.calls) == 1  # served from cache
    client.search("other")  # different URL -> new call
    assert len(fetch.calls) == 2
    now[0] += 61  # past TTL -> refetch
    client.search("x")
    assert len(fetch.calls) == 3
    # Mutating a returned payload must not poison the cache copy of the
    # raw response (normalization rebuilds dicts from the cached raw).
    first["results"][0]["title"] = "mutated"
    assert client.search("x")["results"][0]["title"] == "Search Song"
    assert len(fetch.calls) == 3


# -------------------------------- errors --------------------------------- #
def test_upstream_error_raises_without_leaking_key():
    client = make_client(FakeFetch(fail_status=429))
    with pytest.raises(Spotify23Error) as excinfo:
        client.search("x")
    assert excinfo.value.status == 429
    assert "quota exceeded" in str(excinfo.value)
    assert "test-key" not in str(excinfo.value)
