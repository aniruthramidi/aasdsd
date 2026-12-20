"""TIDAL (tidalapi) integration: metadata only, all mocked.

No real login/network: a fake tidalapi Session is injected. Asserts
device-OAuth start/check, search/playlist/favorite normalization with
tidal.com deep links, not-linked states, and that no stream/audio URL
field ever appears in a response (and get_stream/get_url are never
called -- the fakes raise if touched).
"""
import json
import sys
from concurrent.futures import Future
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.tidal import (TidalClient, TidalNotLinked, normalize_playlist,
                       normalize_track)

FORBIDDEN = {"audioUrl", "audio_url", "streamUrl", "stream_url",
             "stream", "downloadUrl", "download_url", "manifest", "urls"}


def assert_no_stream_fields(payload):
    text = json.dumps(payload)
    for key in FORBIDDEN:
        assert f'"{key}"' not in text, f"forbidden field {key} in {text}"
    assert "access_token" not in text and "refresh_token" not in text
    assert "device_code" not in text and "deviceCode" not in text


class FakeAlbum:
    id, name, num_tracks, year, duration = 22, "Fake Album", 10, 2024, 2400

    def image(self, dimensions=320):
        return f"https://resources.tidal.com/images/fake/{dimensions}x{dimensions}.jpg"


class FakeTrack:
    id, name, duration, explicit = 11, "Fake Song", 213, False
    artist = SimpleNamespace(id=33, name="Fake Artist")
    artists = [artist]
    album = FakeAlbum()

    def get_stream(self):  # must never be called
        raise AssertionError("get_stream called!")

    def get_url(self):
        raise AssertionError("get_url called!")


class FakePlaylist:
    id, name, description = "pl-uuid-1", "My Playlist", "desc"
    num_tracks, duration = 5, 1000
    creator = SimpleNamespace(name="Aniruth")

    def image(self, dimensions=480, wide_fallback=True):
        return f"https://resources.tidal.com/images/pl/{dimensions}x{dimensions}.jpg"


class FakeFavorites:
    def tracks(self, limit=50):
        return [FakeTrack()]

    def albums(self, limit=50):
        return [FakeAlbum()]

    def artists(self, limit=50):
        return [SimpleNamespace(id=33, name="Fake Artist",
                                image=lambda d=320: "https://img/a.jpg")]

    def playlists(self, limit=50):
        return [FakePlaylist()]


class FakeUser:
    id, username = 99, "aniruth"
    favorites = FakeFavorites()

    def playlists(self):
        return [FakePlaylist()]


class FakeSession:
    """Mimics tidalapi.Session surface used by app.tidal."""

    def __init__(self, *, approve=True):
        self.approve = approve
        self._logged_in = False
        self.user = FakeUser()
        self.token_type = "Bearer"
        self.access_token = "secret-access"
        self.refresh_token = "secret-refresh"
        self.expiry_time = None
        self.search_calls = []

    def login_oauth(self):
        login = SimpleNamespace(
            verification_uri="https://link.tidal.com",
            verification_uri_complete="https://link.tidal.com/ABCD",
            user_code="ABCD", device_code="secret-device",
            expires_in=300, interval=5)
        future = Future()
        if self.approve:
            self._logged_in = True
            future.set_result(True)
        return login, future

    def check_login(self):
        return self._logged_in

    def load_oauth_session(self, token_type, access, refresh=None, expiry=None):
        self._logged_in = access == "secret-access"
        return self._logged_in

    def search(self, query, models=None, limit=50):
        self.search_calls.append((query, models, limit))
        return SimpleNamespace(
            tracks=[FakeTrack()], albums=[FakeAlbum()],
            artists=[SimpleNamespace(id=33, name="Fake Artist",
                                     image=lambda d=320: "https://img/a.jpg")],
            playlists=[FakePlaylist()])


def make_client(tmp_path, approve=True):
    sessions = []

    def factory():
        session = FakeSession(approve=approve)
        sessions.append(session)
        return session

    return TidalClient(data_dir=tmp_path, session_factory=factory), sessions


def make_app(tmp_path, approve=True):
    tidal, sessions = make_client(tmp_path, approve)
    app = create_app(data_dir=tmp_path)
    app.state.tidal_client_factory = lambda: tidal
    return TestClient(app), tidal, sessions


# ---------------------------------------------------------------- unit -- #
def test_normalize_track_metadata_only():
    out = normalize_track(FakeTrack())
    assert out["id"] == "11" and out["title"] == "Fake Song"
    assert out["artist"] == "Fake Artist" and out["album"] == "Fake Album"
    assert out["duration"] == 213 and out["durationMs"] == 213000
    assert out["cover"].endswith("640x640.jpg")
    assert out["tidalUrl"] == "https://tidal.com/track/11"
    assert_no_stream_fields(out)


def test_normalize_playlist_deep_link():
    out = normalize_playlist(FakePlaylist())
    assert out["tidalUrl"] == "https://tidal.com/playlist/pl-uuid-1"
    assert out["trackCount"] == 5
    assert_no_stream_fields(out)


def test_status_not_linked(tmp_path):
    tidal, _ = make_client(tmp_path)
    status = tidal.status()
    assert status["configured"] is True and status["linked"] is False
    assert_no_stream_fields(status)


def test_search_requires_link(tmp_path):
    tidal, _ = make_client(tmp_path)
    with pytest.raises(TidalNotLinked):
        tidal.search("fake")


def test_login_flow_saves_tokens_server_side_only(tmp_path):
    tidal, _ = make_client(tmp_path)
    start = tidal.login_start()
    assert start["verificationUrl"] == "https://link.tidal.com/ABCD"
    assert start["userCode"] == "ABCD" and start["expiresIn"] == 300
    assert_no_stream_fields(start)  # device_code never returned
    check = tidal.login_check()
    assert check["linked"] is True and check["user"]["username"] == "aniruth"
    assert_no_stream_fields(check)
    saved = json.loads((tmp_path / "tidal-session.json").read_text())
    assert saved["access_token"] == "secret-access"  # server-side file only
    assert oct((tmp_path / "tidal-session.json").stat().st_mode)[-3:] == "600"
    assert not (tmp_path / "tidal-pending.json").exists()


def test_login_pending_then_logout(tmp_path):
    tidal, _ = make_client(tmp_path, approve=False)
    tidal.login_start()
    assert tidal.login_check()["pending"] is True
    assert tidal.logout()["linked"] is False
    assert tidal.login_check()["pending"] is False


def test_search_playlists_favorites_after_link(tmp_path):
    tidal, _ = make_client(tmp_path)
    tidal.login_start(); tidal.login_check()
    found = tidal.search("fake", "tracks")
    assert found["tracks"][0]["tidalUrl"] == "https://tidal.com/track/11"
    assert found["results"] == found["tracks"]
    assert_no_stream_fields(found)
    assert tidal.playlists()["playlists"][0]["title"] == "My Playlist"
    assert tidal.favorites("tracks")["tracks"][0]["title"] == "Fake Song"
    assert tidal.favorites("albums")["albums"][0]["tidalUrl"] == \
        "https://tidal.com/album/22"


# ----------------------------------------------------------------- API -- #
def test_api_status_and_not_linked_states(tmp_path):
    client, _, _ = make_app(tmp_path)
    status = client.get("/api/tidal/status").json()
    assert status["linked"] is False and status["configured"] is True
    assert client.get("/api/tidal/search", params={"q": "x"}).status_code == 401
    assert client.get("/api/tidal/playlists").status_code == 401
    assert client.get("/api/tidal/favorites").status_code == 401
    health = client.get("/api/health").json()
    assert health["tidalConfigured"] is True
    assert health["tidalLinked"] is False


def test_api_login_search_playlists_logout(tmp_path):
    client, _, _ = make_app(tmp_path)
    start = client.post("/api/tidal/login/start")
    assert start.status_code == 200
    assert start.json()["userCode"] == "ABCD"
    assert_no_stream_fields(start.json())
    check = client.post("/api/tidal/login/check").json()
    assert check["linked"] is True
    assert client.get("/api/tidal/login/check").json()["linked"] is True
    found = client.get("/api/tidal/search",
                       params={"q": "fake", "type": "all"}).json()
    assert found["tracks"][0]["tidalUrl"] == "https://tidal.com/track/11"
    assert found["albums"][0]["tidalUrl"] == "https://tidal.com/album/22"
    assert found["artists"][0]["tidalUrl"] == "https://tidal.com/artist/33"
    assert_no_stream_fields(found)
    playlists = client.get("/api/tidal/playlists").json()
    assert playlists["playlists"][0]["title"] == "My Playlist"
    favorites = client.get("/api/tidal/favorites",
                           params={"type": "tracks"}).json()
    assert favorites["tracks"][0]["title"] == "Fake Song"
    assert client.post("/api/tidal/logout").json()["linked"] is False
    assert client.get("/api/tidal/search", params={"q": "x"}).status_code == 401
