"""Phase 2: Verome primary + ytmusicapi fallback, lyrics chain, Discord.

Verome payloads mirror the shapes in Kirazul/Verome-API source
(routes/*, services/entities|discovery|lyrics|ytmusic-parser.ts).
All network is mocked.
"""
import os, sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
for var in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "DISCORD_CLIENT_ID",
            "DISCORD_CLIENT_SECRET", "DISCORD_REDIRECT_URI"):
    os.environ.pop(var, None)

import pytest
from fastapi.testclient import TestClient

from app.discord import DiscordClient, build_presence
from app.lyrics import normalize_lrc_text
from app.main import create_app
from app.verome import VeromeClient, VeromeError, default_verome_client

SONG_ITEM = {"title": "Verome Song", "thumbnails": [{"url": "https://img/v.jpg"}],
             "videoId": "vid1", "browseId": None,
             "artists": [{"name": "Artist One", "id": "UC1"}],
             "duration": "3:45", "resultType": "song"}


class FakeVeromeFetch:
    """fetch(url) -> (status, json) with source-accurate payloads."""

    def __init__(self, fail=False, lyrics_ok=True):
        self.urls = []
        self.fail = fail
        self.lyrics_ok = lyrics_ok

    def __call__(self, url):
        self.urls.append(url)
        if self.fail:
            raise ConnectionError("Remote end closed connection")
        path = urlparse(url).path
        if path == "/api/search":
            q = parse_qs(urlparse(url).query)
            assert q["fallback"] == ["0"]
            if q.get("filter") == ["albums"]:
                return 200, {"query": q["q"][0], "filter": "albums", "results": [
                    {"title": "Official Album", "browseId": "MPRE1",
                     "thumbnails": [{"url": "https://img/a.jpg"}],
                     "artists": [{"name": "Artist One", "id": "UC1"}],
                     "resultType": "album"}]}
            if q.get("filter") == ["playlists"]:
                # Verome labels playlists "album" (browseId, not UC) — the
                # client must infer playlist from the filter.
                return 200, {"results": [
                    {"title": "Mix", "browseId": "VLPL1", "resultType": "album",
                     "thumbnails": [{"url": "https://img/p.jpg"}], "artists": []}]}
            return 200, {"results": [SONG_ITEM,
                                     {"title": "Artist One", "browseId": "UC1",
                                      "thumbnails": [{"url": "https://img/u.jpg"}],
                                      "artists": [], "resultType": "artist"}],
                         "continuationToken": None}
        if path == "/api/songs/vid1":
            return 200, {"success": True,
                         "song": {"videoId": "vid1", "title": "Verome Song",
                                  "duration": "225", "thumbnail": "https://img/v.jpg"},
                         "artist": {"name": "Artist One", "browseId": "UC1"},
                         "album": {"browseId": "MPRE1"}}
        if path == "/api/albums/MPRE1":
            return 200, {"success": True,
                         "album": {"browseId": "MPRE1", "title": "Official Album",
                                   "year": "2024", "thumbnail": "https://img/a.jpg",
                                   "trackCount": 1},
                         "artist": {"name": "Artist One", "browseId": "UC1"},
                         "tracks": [{"videoId": "vid1", "title": "Verome Song",
                                     "duration": "3:45", "trackNumber": 1}]}
        if path == "/api/artists/UC1":
            return 200, {"success": True,
                         "artist": {"browseId": "UC1", "name": "Artist One",
                                    "description": "Bio", "thumbnail": "https://img/u.jpg",
                                    "subscribers": "1M"},
                         "topSongs": [{"videoId": "vid1", "title": "Verome Song",
                                       "thumbnail": "https://img/v.jpg"}],
                         "albums": [{"browseId": "MPRE1", "title": "Official Album",
                                     "year": "2024", "thumbnail": "https://img/a.jpg"}],
                         "singles": []}
        if path == "/api/playlists/PL1":
            return 200, {"playlistId": "PL1", "title": "Mix", "author": "Someone",
                         "description": "d", "thumbnail": "https://img/p.jpg",
                         "trackCount": 1, "tracks": [SONG_ITEM]}
        if path == "/api/charts":
            return 200, [{"title": "Top songs", "items": [SONG_ITEM]}]
        if path == "/api/trending":
            assert parse_qs(urlparse(url).query)["country"] == ["India"]
            return 200, {"success": True, "country": "India", "tracks": [
                {"name": "Verome Song", "artist": "Artist One", "videoId": "vid1",
                 "thumbnail": "https://img/v.jpg", "duration": "3:45"}]}
        if path == "/api/radio":
            return 200, {"success": True, "seedVideoId": "vid1", "tracks": [
                {"videoId": "vid2", "title": "Radio Song", "author": "Artist Two",
                 "thumbnail": "https://img/r.jpg"}]}
        if path == "/api/related/vid1":
            return 200, {"success": True, "data": [
                {"videoId": "vid3", "title": "Related Song", "artist": "Artist Three",
                 "thumbnail": "https://img/x.jpg", "duration": "2:00"}]}
        if path == "/api/top/artists":
            return 200, {"success": True, "artists": [
                {"name": "Artist One", "browseId": "UC1",
                 "thumbnail": "https://img/u.jpg"}]}
        if path == "/api/top/tracks":
            return 200, {"success": True, "tracks": [
                {"name": "Verome Song", "artist": "Artist One", "videoId": "vid1",
                 "thumbnail": "https://img/v.jpg", "duration": "3:45"}]}
        if path == "/api/lyrics":
            if not self.lyrics_ok:
                return 200, {"success": False, "error": "Lyrics not found"}
            return 200, {"success": True, "trackName": "Verome Song",
                         "artistName": "Artist One", "albumName": "Official Album",
                         "duration": 225, "plainLyrics": "la la\nla la",
                         "syncedLyrics": "[00:01.00]la la\n[00:03.00]la la"}
        raise AssertionError(f"unexpected Verome URL {url}")


class FakePublic:
    """ytmusicapi fallback double (distinct ids so source is obvious)."""
    def search(self, q, filter=None, limit=20):
        return [{"videoId": "yt1", "title": "YT Song", "resultType": "song",
                 "artists": [{"id": "UC9", "name": "YT Artist"}],
                 "duration": "1:00", "thumbnails": []}]
    def get_watch_playlist(self, videoId=None, radio=False, limit=25):
        return {"tracks": [{"videoId": "yt2", "title": "Watch Song",
                            "artists": [{"id": "UC9", "name": "YT Artist"}]}],
                "lyrics": None}
    def get_charts(self, country="ZZ"):
        return {"videos": [{"title": "Trending", "playlistId": "PLtrend"}]}
    def get_playlist(self, pid, limit=100):
        return {"id": pid, "title": "Mix", "tracks": [
            {"videoId": "yt1", "title": "YT Song",
             "artists": [{"id": "UC9", "name": "YT Artist"}]}]}


def make_client(tmp_path, fetch=None, lrclib=None, lrcapi=None, discord=None):
    app = create_app(data_dir=tmp_path)
    fetch = fetch or FakeVeromeFetch()
    app.state.verome_client_factory = lambda: VeromeClient(
        "https://verome.test", fetch=fetch)
    app.state.public_client_factory = lambda: FakePublic()
    app.state.lrclib_fetcher = lrclib or (lambda *a: None)
    app.state.lrcapi_fetcher = lrcapi or (lambda *a: None)
    if discord is not None:
        app.state.discord_client_factory = lambda: discord
    return TestClient(app, raise_server_exceptions=False), app, fetch


# ------------------------------- Verome ---------------------------------- #
def test_verome_search_and_details_normalized(tmp_path):
    c, _, fetch = make_client(tmp_path)
    data = c.get("/api/search", params={"q": "x"}).json()
    assert data["source"] == "verome"
    assert [r["type"] for r in data["results"]] == ["song", "artist"]
    assert data["results"][0]["durationSeconds"] == 225
    assert data["results"][0]["thumbnailUrl"] == "https://img/v.jpg"

    playlists = c.get("/api/search",
                      params={"q": "x", "filter": "playlists"}).json()["results"]
    assert playlists[0]["type"] == "playlist" and playlists[0]["id"] == "PL1"

    song = c.get("/api/songs/vid1").json()
    assert song["title"] == "Verome Song" and song["artist"] == "Artist One"
    assert song["album"] == {"id": "MPRE1", "title": None}
    assert song["durationSeconds"] == 225 and song["durationMs"] == 225000

    album = c.get("/api/albums/MPRE1").json()
    assert album["artist"] == "Artist One" and album["year"] == "2024"
    assert album["tracks"][0]["album"]["title"] == "Official Album"
    assert album["tracks"][0]["thumbnailUrl"] == "https://img/a.jpg"

    artist = c.get("/api/artists/UC1").json()
    assert artist["name"] == "Artist One" and artist["description"] == "Bio"
    assert artist["topSongs"][0]["artist"] == "Artist One"
    assert artist["albums"][0]["id"] == "MPRE1" and artist["singles"] == []

    playlist = c.get("/api/playlists/PL1").json()
    assert playlist["author"] == "Someone" and playlist["tracks"][0]["id"] == "vid1"

    assert all("/api/stream" not in u and "/api/proxy" not in u
               for u in fetch.urls)


def test_verome_discovery_endpoints(tmp_path):
    c, _, _ = make_client(tmp_path)
    charts = c.get("/api/charts", params={"country": "IN"}).json()
    assert charts["source"] == "verome"
    assert charts["sections"][0]["items"][0]["id"] == "vid1"
    assert charts["tracks"][0]["id"] == "vid1"

    trending = c.get("/api/trending", params={"country": "IN"}).json()
    assert trending["tracks"][0]["title"] == "Verome Song"
    tp = c.get("/api/trending-playlist", params={"country": "IN"}).json()
    assert tp["playlist"]["tracks"][0]["id"] == "vid1"

    radio = c.get("/api/radio", params={"videoId": "vid1"}).json()
    assert radio["tracks"][0]["artist"] == "Artist Two"
    related = c.get("/api/related/vid1").json()
    assert related["tracks"][0]["durationSeconds"] == 120
    assert c.get("/api/top/artists", params={"country": "IN"}).json(
    )["artists"][0]["id"] == "UC1"
    assert c.get("/api/top/tracks", params={"country": "IN"}).json(
    )["tracks"][0]["id"] == "vid1"

    featured = c.get("/api/featured-albums").json()
    assert featured["albums"] and featured["albums"][0]["id"] == "MPRE1"


def test_verome_failure_falls_back_to_ytmusicapi(tmp_path):
    c, _, _ = make_client(tmp_path, fetch=FakeVeromeFetch(fail=True))
    data = c.get("/api/search", params={"q": "x"}).json()
    assert data["source"] == "ytmusicapi"
    assert data["results"][0]["id"] == "yt1"
    trending = c.get("/api/trending", params={"country": "IN"}).json()
    assert trending["playlistId"] == "PLtrend"
    assert trending["tracks"][0]["id"] == "yt1"
    radio = c.get("/api/radio", params={"videoId": "vid1"}).json()
    assert radio["source"] == "ytmusicapi" and radio["tracks"][0]["id"] == "yt2"
    featured = c.get("/api/featured-albums").json()
    assert featured["albums"] == []  # fallback searched, no official albums


def test_verome_config_and_stream_guard(monkeypatch):
    monkeypatch.setenv("VEROME_API_URL", "off")
    assert default_verome_client() is None
    monkeypatch.setenv("VEROME_API_URL", "https://example.test/")
    assert default_verome_client().base_url == "https://example.test"
    called = []
    client = VeromeClient("https://verome.test",
                          fetch=lambda u: called.append(u) or (200, {}))
    with pytest.raises(VeromeError):
        client._get("/api/stream", {"id": "vid1"})
    with pytest.raises(VeromeError):
        client._get("/api/proxy", {"url": "https://x"})
    assert called == []


# ------------------------------- lyrics ---------------------------------- #
def test_lyrics_chain_verome_first(tmp_path):
    calls = []
    c, _, _ = make_client(
        tmp_path,
        lrclib=lambda *a: calls.append("lrclib"),
        lrcapi=lambda *a: calls.append("lrcapi"))
    data = c.get("/api/lyrics/vid1",
                 params={"title": "Verome Song", "artist": "Artist One"}).json()
    assert data["available"] and data["synced"] and data["source"] == "Verome"
    assert data["lines"][0] == {"timeMs": 1000, "text": "la la"}
    assert calls == []  # chain stopped at Verome


def test_lyrics_chain_lrclib_then_lrcapi(tmp_path):
    order = []
    def lrclib(*a):
        order.append("lrclib"); return None
    def lrcapi(title, artist, album, duration):
        order.append("lrcapi")
        return normalize_lrc_text("[Verse]\n[00:09.731]hello from lrcapi")
    c, _, _ = make_client(tmp_path, fetch=FakeVeromeFetch(lyrics_ok=False),
                          lrclib=lrclib, lrcapi=lrcapi)
    data = c.get("/api/lyrics/vid1",
                 params={"title": "X", "artist": "Y"}).json()
    assert order == ["lrclib", "lrcapi"]
    assert data["source"] == "LrcApi" and data["synced"] is True
    assert data["lines"] == [{"timeMs": 9731, "text": "hello from lrcapi"}]
    assert data["lyrics"] == "hello from lrcapi"  # [Verse] tag stripped


def test_lyrics_unavailable_after_full_chain(tmp_path):
    c, _, _ = make_client(tmp_path, fetch=FakeVeromeFetch(fail=True))
    data = c.get("/api/lyrics/vid1",
                 params={"title": "X", "artist": "Y"}).json()
    assert data["available"] is False and "LrcApi" in data["reason"]


def test_normalize_lrc_text_plain():
    out = normalize_lrc_text("[Chorus]\nplain line\nanother")
    assert out["synced"] is False and out["lyrics"] == "plain line\nanother"
    assert normalize_lrc_text("") is None
    assert normalize_lrc_text('{"message":"not found"}') is None


# ------------------------------- Discord --------------------------------- #
def fake_discord():
    seen = {}
    def transport(method, url, headers, body):
        seen.setdefault("calls", []).append((method, url, headers, body))
        if url.endswith("/oauth2/token"):
            assert b"grant_type=authorization_code" in body
            assert b"code=good-code" in body
            return 200, {"access_token": "tok-secret", "refresh_token": "ref",
                         "token_type": "Bearer", "scope": "identify",
                         "expires_in": 604800}
        if url.endswith("/users/@me"):
            assert headers["Authorization"] == "Bearer tok-secret"
            return 200, {"id": "123", "username": "aniruth",
                         "global_name": "Aniruth", "avatar": "abc"}
        raise AssertionError(url)
    client = DiscordClient(
        {"client_id": "cid", "client_secret": "csecret",
         "redirect_uri": "https://tunely.test/api/discord/callback"},
        transport=transport)
    return client, seen


def test_discord_unconfigured_is_clear_503(tmp_path, monkeypatch):
    for var in ("DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET",
                "DISCORD_REDIRECT_URI"):
        monkeypatch.delenv(var, raising=False)
    c, _, _ = make_client(tmp_path)
    status = c.get("/api/discord/status").json()
    assert status["configured"] is False and status["linked"] is False
    r = c.get("/api/discord/start")
    assert r.status_code == 503 and "DISCORD_CLIENT_ID" in r.json()["detail"]
    r = c.get("/api/discord/callback", params={"code": "x", "state": "y"})
    assert r.status_code == 503
    assert c.get("/api/health").json()["discordConfigured"] is False


def test_discord_link_flow_and_presence(tmp_path, monkeypatch):
    monkeypatch.setenv("DISCORD_CLIENT_ID", "cid")
    monkeypatch.setenv("DISCORD_CLIENT_SECRET", "csecret")
    monkeypatch.setenv("DISCORD_REDIRECT_URI",
                       "https://tunely.test/api/discord/callback")
    discord, _ = fake_discord()
    c, app, _ = make_client(tmp_path, discord=discord)

    start = c.get("/api/discord/start").json()
    assert start["authUrl"].startswith("https://discord.com/oauth2/authorize?")
    assert "scope=identify" in start["authUrl"]
    assert "client_id=cid" in start["authUrl"]

    # Callback lands in a fresh browser (no app cookie): signed state
    # must still resolve the session.
    browser = TestClient(app, raise_server_exceptions=False)
    bad = browser.get("/api/discord/callback",
                      params={"code": "good-code", "state": "tampered"})
    assert bad.status_code == 400
    done = browser.get("/api/discord/callback",
                       params={"code": "good-code", "state": start["state"]})
    assert done.status_code == 200, done.text
    assert done.json()["user"] == {
        "id": "123", "username": "aniruth", "globalName": "Aniruth",
        "avatarUrl": "https://cdn.discordapp.com/avatars/123/abc.png"}
    assert "tok-secret" not in done.text and "csecret" not in done.text

    # Replay of the same state is rejected.
    replay = browser.get("/api/discord/callback",
                         params={"code": "good-code", "state": start["state"]})
    assert replay.status_code == 400

    # App polls with the state it got from /start.
    status = c.get("/api/discord/status",
                   params={"state": start["state"]}).json()
    assert status["linked"] is True and status["user"]["username"] == "aniruth"

    presence = c.post("/api/discord/presence", json={
        "title": "Verome Song", "artist": "Artist One", "album": "Official Album",
        "thumbnailUrl": "https://img/a.jpg", "durationSeconds": 225,
        "positionSeconds": 30, "isPlaying": True}).json()
    activity = presence["presence"]
    assert activity["name"] == "Tunely" and activity["type"] == 2
    assert activity["details"] == "Verome Song"
    assert activity["state"] == "Artist One"
    assert activity["assets"]["large_image"] == "https://img/a.jpg"
    assert activity["assets"]["large_text"] == "Official Album"
    assert activity["timestamps"]["end"] - activity["timestamps"]["start"] == 225000
    assert c.get("/api/discord/presence").json()["presence"] == activity

    cleared = c.post("/api/discord/presence",
                     json={"isPlaying": False}).json()
    assert cleared["presence"] is None
    assert c.get("/api/discord/presence").json()["presence"] is None

    assert c.post("/api/discord/logout").json()["linked"] is False
    assert c.get("/api/discord/status").json()["linked"] is False


def test_build_presence_variants():
    p = build_presence({"song": "S", "artist": "A", "durationMs": 1000,
                        "startedAtMs": 5000}, now_ms=9999)
    assert p["timestamps"] == {"start": 5000, "end": 6000}
    assert "assets" not in p
    assert build_presence({"title": "S", "isPlaying": False}) is None
    assert build_presence({}) is None
