import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient
from app.lyrics import parse_lrc, select_lrclib_result
from app.main import SessionStore, create_app, default_data_dir

SONG = {"videoId": "abc123", "title": "Test Song",
        "artists": [{"id": "UC1", "name": "Artist One"}]}


class FakePublic:
    """Watch playlist with a lyrics browseId + timed lyrics."""
    def get_watch_playlist(self, videoId=None, limit=25):
        return {"tracks": [SONG], "playlistId": "PLx", "lyrics": "MPLYt123"}
    def get_lyrics(self, browse_id, timestamps=False):
        assert browse_id == "MPLYt123" and timestamps is True
        class Line:  # ytmusicapi LyricLine shape
            def __init__(self, text, start_time, end_time):
                self.text, self.start_time, self.end_time = text, start_time, end_time
        class Timed:
            lyrics = [Line("second line", 5000, 7000), Line("first line", 1000, 3000)]
            source = "Source: LyricFind"
            hasTimestamps = True
        return Timed()
    def search(self, q, filter=None, limit=20):
        if filter == "albums":
            return [{"resultType": "album", "browseId": f"MPRE-{q[:4]}",
                     "title": f"{q} album", "year": "2026",
                     "artists": [{"id": "UC1", "name": "Artist One"}]}]
        if filter == "playlists":
            return [{"resultType": "playlist", "playlistId": f"PL-{q[:4]}",
                     "title": f"{q} playlist", "count": "20"}]
        return [SONG]
    def get_charts(self, country="ZZ"):
        return {"videos": [{"title": "Trending", "playlistId": "PLtrend"}]}
    def get_playlist(self, pid, limit=100):
        return {"id": pid, "title": "Trending IN", "tracks": [SONG]}


class NoLyricsPublic(FakePublic):
    def get_watch_playlist(self, videoId=None, limit=25):
        return {"tracks": [SONG], "playlistId": None, "lyrics": None}


class BrokenPublic(FakePublic):
    def get_watch_playlist(self, videoId=None, limit=25):
        raise RuntimeError("upstream exploded")


def make_client(tmp_path, public=None, lrclib=None, oauth=None):
    app = create_app(data_dir=tmp_path)
    app.state.verome_client_factory = lambda: None  # offline: ytmusicapi path
    app.state.lrcapi_fetcher = lambda *a: None
    app.state.public_client_factory = lambda: public or FakePublic()
    app.state.lrclib_fetcher = lrclib or (lambda *a: None)
    if oauth is not None:
        app.state.oauth_factory = lambda: oauth
    return TestClient(app, raise_server_exceptions=False), app


# ------------------------------- lyrics ---------------------------------- #
def test_lyrics_timed_from_youtube(tmp_path):
    c, _ = make_client(tmp_path)
    r = c.get("/api/lyrics/abc123")
    assert r.status_code == 200
    data = r.json()
    assert data["available"] is True and data["synced"] is True
    assert data["source"] == "Source: LyricFind"
    assert data["lines"] == [{"timeMs": 1000, "text": "first line", "endTimeMs": 3000},
                             {"timeMs": 5000, "text": "second line", "endTimeMs": 7000}]
    assert data["lyrics"] == "first line\nsecond line"
    assert data["title"] == "Test Song" and data["artist"] == "Artist One"


def test_lyrics_lrclib_fallback_uses_query_params(tmp_path):
    seen = {}
    def fake_lrclib(title, artist, album, duration):
        seen.update(title=title, artist=artist, album=album, duration=duration)
        return {"available": True, "synced": True, "lyrics": "la la",
                "lines": [{"timeMs": 0, "text": "la la"}], "source": "LRCLIB"}
    c, _ = make_client(tmp_path, public=NoLyricsPublic(), lrclib=fake_lrclib)
    data = c.get("/api/lyrics/abc123",
                 params={"title": "My Song", "artist": "Me", "durationSeconds": 200}).json()
    assert data["available"] is True and data["source"] == "LRCLIB"
    assert seen == {"title": "My Song", "artist": "Me", "album": None, "duration": 200}


def test_lyrics_lrclib_fallback_derives_title_from_watch(tmp_path):
    c, _ = make_client(tmp_path, public=NoLyricsPublic(),
                       lrclib=lambda t, a, al, d: {"available": True, "synced": False,
                           "lyrics": f"{t} by {a}", "lines": [], "source": "LRCLIB"})
    data = c.get("/api/lyrics/abc123").json()
    assert data["lyrics"] == "Test Song by Artist One"


def test_lyrics_honest_unavailable_and_upstream_failure(tmp_path):
    for public in (NoLyricsPublic(), BrokenPublic()):
        c, _ = make_client(tmp_path, public=public)
        r = c.get("/api/lyrics/abc123", params={"title": "Nope", "artist": "Nobody"})
        assert r.status_code == 200
        data = r.json()
        assert data["available"] is False and data["lyrics"] is None
        assert data["lines"] == [] and data["source"] is None and data["reason"]


def test_parse_lrc_and_lrclib_selection():
    lines = parse_lrc("[00:01.50]hello\n[01:02.345]world\n[ti:ignored]\nplain")
    assert lines == [{"timeMs": 1500, "text": "hello"},
                     {"timeMs": 62345, "text": "world"}]
    results = [
        {"trackName": "Other", "artistName": "Someone", "plainLyrics": "x"},
        {"trackName": "Test Song", "artistName": "Artist One", "duration": 201,
         "syncedLyrics": "[00:01.00]la", "plainLyrics": "la"},
    ]
    picked = select_lrclib_result(results, "Test Song", "Artist One", 200)
    assert picked["synced"] is True and picked["lines"][0]["timeMs"] == 1000


# --------------------------- auth error paths ---------------------------- #
def _set_dummy_env(monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "dummy-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "dummy-secret")


def test_auth_start_invalid_client_dict_is_json_400_not_500(tmp_path, monkeypatch):
    _set_dummy_env(monkeypatch)
    class BadCreds:
        def get_code(self):  # what Google/ytmusicapi returns for a bad client
            return {"error": "invalid_client",
                    "error_description": "The OAuth client was not found."}
    c, _ = make_client(tmp_path, oauth=BadCreds())
    r = c.post("/api/auth/start")
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/json")
    assert "invalid_client" in r.json()["detail"]
    assert "dummy-secret" not in r.text


def test_auth_start_raised_bad_client_and_network_error(tmp_path, monkeypatch):
    _set_dummy_env(monkeypatch)
    class BadOAuthClient(Exception):
        pass
    class Raising:
        def get_code(self):
            raise BadOAuthClient("OAuth client failure. Most likely mismatch.")
    c, _ = make_client(tmp_path, oauth=Raising())
    r = c.post("/api/auth/start")
    assert r.status_code == 400 and "invalid_client" in r.json()["detail"]

    class Down:
        def get_code(self):
            raise ConnectionError("dns failed for dummy-secret host")
    c, _ = make_client(tmp_path, oauth=Down())
    r = c.post("/api/auth/start")
    assert r.status_code == 502 and "dummy-secret" not in r.text


def test_auth_poll_pending_then_denied(tmp_path, monkeypatch):
    _set_dummy_env(monkeypatch)
    class Creds:
        def __init__(self): self.polls = 0
        def get_code(self):
            return {"device_code": "d1", "user_code": "ABC",
                    "verification_url": "https://www.google.com/device",
                    "expires_in": 1800, "interval": 5}
        def token_from_code(self, device_code):
            self.polls += 1
            if self.polls == 1:
                return {"error": "authorization_pending"}
            return {"error": "access_denied"}
    c, _ = make_client(tmp_path, oauth=Creds())
    assert c.post("/api/auth/start").status_code == 200
    pending = c.post("/api/auth/poll")
    assert pending.status_code == 200 and pending.json()["linked"] is False
    denied = c.post("/api/auth/poll")
    assert denied.status_code == 400 and "access_denied" in denied.json()["detail"]


def test_session_store_readonly_dir_falls_back(tmp_path, monkeypatch):
    _set_dummy_env(monkeypatch)
    store = SessionStore(Path("/proc/tunely-data"))
    store.update("sid1", pending={"device_code": "x"})  # must not raise
    assert store.get("sid1")["pending"]["device_code"] == "x"
    assert "/proc" not in str(store.dir)  # fell back to /tmp

    # End-to-end: auth/start against a read-only data dir is 200, not 500.
    app = create_app(data_dir=Path("/proc/tunely-data"))
    class Good:
        def get_code(self):
            return {"device_code": "d", "user_code": "ABC",
                    "verification_url": "https://www.google.com/device",
                    "expires_in": 1800, "interval": 5}
    app.state.oauth_factory = lambda: Good()
    r = TestClient(app, raise_server_exceptions=False).post("/api/auth/start")
    assert r.status_code == 200 and r.json()["userCode"] == "ABC"


def test_default_data_dir_vercel_is_tmp(monkeypatch):
    monkeypatch.delenv("TUNELY_DATA_DIR", raising=False)
    monkeypatch.setenv("VERCEL", "1")
    assert str(default_data_dir()).startswith("/tmp")
    monkeypatch.setenv("TUNELY_DATA_DIR", "/tmp/custom-tunely")
    assert default_data_dir() == Path("/tmp/custom-tunely")


def test_session_cookie_flags_on_vercel(tmp_path, monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    c, _ = make_client(tmp_path)
    cookie = c.get("/api/auth/status").headers.get("set-cookie", "")
    assert "HttpOnly" in cookie and "Secure" in cookie
    assert "SameSite=lax" in cookie and "Path=/" in cookie


# ------------------------- movie hits / trending ------------------------- #
def test_movie_hits_sections(tmp_path):
    c, _ = make_client(tmp_path)
    data = c.get("/api/movie-hits").json()
    assert [s["language"] for s in data["sections"]] == ["Bollywood", "Telugu", "Tamil"]
    assert data["month"] and data["year"]
    # official artist albums only; playlists key kept for shape compat
    assert all(s["albums"] and s["playlists"] == [] for s in data["sections"])
    assert data["albums"] and data["playlists"] == []
    only = c.get("/api/movie-hits", params={"language": "telugu"}).json()
    assert [s["language"] for s in only["sections"]] == ["Telugu"]


def test_trending_playlist_endpoint(tmp_path):
    c, _ = make_client(tmp_path)
    data = c.get("/api/trending-playlist", params={"country": "IN"}).json()
    assert data["playlist"]["id"] == "PLtrend"
    assert data["tracks"][0]["id"] == "abc123"
    trending = c.get("/api/trending").json()
    assert trending["playlistId"] == "PLtrend" and trending["tracks"]
