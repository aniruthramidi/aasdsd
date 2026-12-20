import os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.pop("GOOGLE_CLIENT_ID", None); os.environ.pop("GOOGLE_CLIENT_SECRET", None)

from fastapi.testclient import TestClient
from app.main import create_app
from app.normalize import normalize_search_result, normalize_song

SONG = {"videoId": "abc123", "title": "Test Song",
        "artists": [{"id": "UC1", "name": "Artist One"}],
        "album": {"id": "MPRE1", "name": "Album One"},
        "duration": "3:45", "thumbnails": [{"url": "https://img/1.jpg", "width": 60, "height": 60}],
        "resultType": "song", "likeStatus": "INDIFFERENT"}

class FakePublic:
    def search(self, q, filter=None, limit=20):
        return [SONG, {"resultType": "artist", "browseId": "UC1", "artist": "Artist One"},
                {"resultType": "album", "browseId": "MPRE1", "title": "Album One",
                 "artists": [{"id": "UC1", "name": "Artist One"}], "year": "2024"},
                {"resultType": "playlist", "playlistId": "PL1", "title": "Mix", "count": "12"}]
    def get_playlist(self, pid, limit=100):
        return {"id": pid, "title": "Mix", "tracks": [SONG]}
    def get_charts(self, country="ZZ"):
        return {"videos": [{"title": "Trending", "playlistId": "PLtrend"}]}

class FakeAuthed(FakePublic):
    def __init__(self): self.calls = []
    def get_library_playlists(self, limit=25):
        return [{"playlistId": "PL9", "title": "Mine", "count": "3", "privacy": "PRIVATE"}]
    def get_liked_songs(self, limit=100): return {"tracks": [SONG]}
    def get_library_songs(self, limit=25): return [SONG]
    def get_library_albums(self, limit=25): return [{"browseId": "MPRE1", "title": "Album One"}]
    def get_library_artists(self, limit=25): return [{"browseId": "UC1", "artist": "Artist One"}]
    def get_history(self): return [SONG]
    def create_playlist(self, title, description, privacy_status="PRIVATE", video_ids=None):
        self.calls.append(("create", title, privacy_status, video_ids)); return "PLnew"
    def add_playlist_items(self, pid, vids): self.calls.append(("add", pid, vids)); return {"status": "ok"}
    def remove_playlist_items(self, pid, videos): self.calls.append(("remove", pid, videos)); return {"status": "ok"}
    def rate_song(self, vid, rating): self.calls.append(("rate_song", vid, rating.value)); return {"status": "ok"}
    def rate_playlist(self, pid, rating): self.calls.append(("rate_playlist", pid, rating.value)); return {"status": "ok"}

class FakeOAuth:
    def get_code(self):
        return {"device_code": "dev123", "user_code": "ABC-DEF-GHI",
                "verification_url": "https://www.google.com/device",
                "expires_in": 1800, "interval": 5}
    def token_from_code(self, device_code):
        assert device_code == "dev123"
        return {"access_token": "tok", "refresh_token": "ref", "expires_in": 3600,
                "scope": "https://www.googleapis.com/auth/youtube", "token_type": "Bearer"}

def make_client(tmp_path, authed=None):
    app = create_app(data_dir=tmp_path)
    fake = authed or FakeAuthed()
    app.state.verome_client_factory = lambda: None  # offline: ytmusicapi path
    app.state.lrcapi_fetcher = lambda *a: None
    app.state.public_client_factory = lambda: FakePublic()
    app.state.authed_client_factory = lambda token: fake
    app.state.oauth_factory = lambda: FakeOAuth()
    return TestClient(app), fake

def test_normalize_song_fields():
    n = normalize_song(SONG)
    assert n["id"] == "abc123" and n["artist"] == "Artist One"
    assert n["album"] == {"id": "MPRE1", "title": "Album One"}
    assert n["durationSeconds"] == 225 and n["durationMs"] == 225000
    assert n["thumbnailUrl"] == "https://img/1.jpg"

def test_health_and_search(tmp_path):
    c, _ = make_client(tmp_path)
    assert c.get("/api/health").json()["ok"] is True
    data = c.get("/api/search", params={"q": "test"}).json()
    types = [r["type"] for r in data["results"]]
    assert types == ["song", "artist", "album", "playlist"]
    assert data["results"][0]["durationMs"] == 225000
    assert c.get("/").status_code == 200  # web tester

def test_library_requires_link(tmp_path):
    c, _ = make_client(tmp_path)
    assert c.get("/api/library/playlists").status_code == 401
    assert c.post("/api/library/playlists", json={"title": "X"}).status_code == 401

def test_auth_start_without_env_is_clear_503(tmp_path, monkeypatch):
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)
    c, _ = make_client(tmp_path)
    r = c.post("/api/auth/start")
    assert r.status_code == 503 and "GOOGLE_CLIENT_ID" in r.json()["detail"]
    # public search still works
    assert c.get("/api/search", params={"q": "x"}).status_code == 200

def test_link_then_library_create_and_like(tmp_path, monkeypatch):
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "cid")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "secret")
    c, fake = make_client(tmp_path)
    start = c.post("/api/auth/start").json()
    assert start["userCode"] == "ABC-DEF-GHI"
    assert c.post("/api/auth/poll").json()["linked"] is True
    assert c.get("/api/auth/status").json()["linked"] is True

    pls = c.get("/api/library/playlists").json()["playlists"]
    assert pls[0]["id"] == "PL9" and pls[0]["title"] == "Mine"
    assert c.get("/api/library/liked").json()["tracks"][0]["id"] == "abc123"
    assert c.get("/api/library/songs").json()["tracks"]
    assert c.get("/api/library/albums").json()["albums"]
    assert c.get("/api/library/artists").json()["artists"]
    assert c.get("/api/library/history").json()["tracks"]

    created = c.post("/api/library/playlists",
                     json={"title": "Roadtrip", "privacy": "PRIVATE", "videoIds": ["abc123"]})
    assert created.status_code == 201 and created.json()["id"] == "PLnew"
    assert c.post("/api/library/playlists/PLnew/items",
                  json={"videoIds": ["abc123"]}).json()["ok"]
    assert c.request("DELETE", "/api/library/playlists/PLnew/items",
                     json={"items": [{"videoId": "abc123", "setVideoId": "s1"}]}).json()["ok"]
    assert c.post("/api/library/songs/abc123/like", json={"rating": "LIKE"}).json()["ok"]
    assert c.post("/api/library/playlists/PL9/like", json={"rating": "LIKE"}).json()["ok"]
    assert ("create", "Roadtrip", "PRIVATE", ["abc123"]) in fake.calls
    assert ("rate_song", "abc123", "LIKE") in fake.calls
    assert ("rate_playlist", "PL9", "LIKE") in fake.calls

    c.post("/api/auth/logout")
    assert c.get("/api/library/playlists").status_code == 401


def test_featured_albums_and_trending(tmp_path):
    c, _ = make_client(tmp_path)
    albums = c.get("/api/featured-albums").json()["albums"]
    assert albums and albums[0]["type"] == "album" and albums[0]["id"] == "MPRE1"
    assert len({a["id"] for a in albums}) == len(albums)  # deduped
    tracks = c.get("/api/trending", params={"country": "IN"}).json()["tracks"]
    assert tracks and tracks[0]["id"] == "abc123"
