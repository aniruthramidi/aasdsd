"""Featured/movie albums: official-artist filtering + personalization."""
import os, sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.pop("GOOGLE_CLIENT_ID", None); os.environ.pop("GOOGLE_CLIENT_SECRET", None)

from fastapi.testclient import TestClient
from app.main import (EXCLUDED_ALBUM_TITLE_KEYWORDS, create_app,
                      is_official_artist_album, language_album_query,
                      parse_csv_param)


def album(browse_id, title, artist_id="UC1", year="2025"):
    artists = [{"id": artist_id, "name": "Artist One"}] if artist_id is not ... else []
    return {"resultType": "album", "browseId": browse_id, "title": title,
            "artists": artists, "year": year,
            "thumbnails": [{"url": "https://img/a.jpg", "width": 60, "height": 60}]}


OFFICIAL = album("MPREofficial", "Devara")
# One compilation/random title per excluded keyword (plus variants).
JUNK_TITLES = [
    "Best of Arijit", "Golden Collection", "90s Jukebox", "Non-Stop Party",
    "Nonstop Hits", "Lofi Beats", "Slowed and Reverb", "Punjabi Remix",
    "Cover Versions", "Bollywood Mashup", "Top 100 Songs", "Hits of 2024",
    "Romantic Songs 2024", "Sad Love Songs", "Viral Hits", "DJ Mix 2024",
    "Instrumental Karaoke Tracks",
]


class RecordingPublic:
    """Returns the same mixed bag for every search; records calls."""

    def __init__(self, results=None, fail_queries=()):
        self.calls = []
        self.results = results
        self.fail_queries = set(fail_queries)

    def search(self, q, filter=None, limit=20):
        self.calls.append({"q": q, "filter": filter, "limit": limit})
        if q in self.fail_queries:
            raise RuntimeError("upstream boom")
        if self.results is not None:
            return list(self.results)
        return [OFFICIAL,
                *[album(f"MPREjunk{i}", t) for i, t in enumerate(JUNK_TITLES)],
                album("MPREnoid", "No Artist Id Album", artist_id=None),
                album("MPREnoartists", "No Artists Album", artist_id=...),
                album("MPREofficial", "Devara (duplicate id)"),
                album("MPREdupeTitle", "devara"),  # duplicate title, new id
                {"resultType": "playlist", "playlistId": "PL1", "title": "Mix"},
                {"resultType": "song", "videoId": "v1", "title": "A Song",
                 "artists": [{"id": "UC1", "name": "Artist One"}]}]


def make_client(tmp_path, public):
    app = create_app(data_dir=tmp_path)
    app.state.verome_client_factory = lambda: None  # offline: ytmusicapi path
    app.state.lrcapi_fetcher = lambda *a: None
    app.state.public_client_factory = lambda: public
    return TestClient(app, raise_server_exceptions=False)


# ------------------------------- unit ----------------------------------- #
@pytest.mark.parametrize("keyword", EXCLUDED_ALBUM_TITLE_KEYWORDS)
def test_every_excluded_keyword_is_filtered(keyword):
    normalized = {"type": "album", "id": "MPRE1",
                  "title": f"Some {keyword.title()} Album",
                  "artists": [{"id": "UC1", "name": "Artist One"}]}
    assert is_official_artist_album(normalized) is False


def test_official_album_rules():
    base = {"type": "album", "id": "MPRE1", "title": "Devara",
            "artists": [{"id": "UC1", "name": "Artist One"}]}
    assert is_official_artist_album(base) is True
    assert is_official_artist_album({**base, "id": None}) is False
    assert is_official_artist_album({**base, "title": ""}) is False
    assert is_official_artist_album({**base, "type": "playlist"}) is False
    # artist present but without an id (compilation-style) is not official
    assert is_official_artist_album(
        {**base, "artists": [{"id": None, "name": "Various Artists"}]}) is False
    assert is_official_artist_album({**base, "artists": []}) is False
    # keyword lookalikes inside other words do not exclude
    assert is_official_artist_album({**base, "title": "Bestie"}) is True
    assert is_official_artist_album({**base, "title": "Django"}) is True


def test_parse_csv_param_and_language_queries():
    assert parse_csv_param(" Telugu, tamil ,Telugu,, ") == ["Telugu", "tamil"]
    assert parse_csv_param("") == [] and parse_csv_param(None) == []
    assert language_album_query("telugu") == "telugu movie album"
    assert language_album_query("Punjabi") == "punjabi album"
    assert language_album_query("english") == "english pop album"
    assert language_album_query("french") == "french album"
    assert language_album_query("telugu", movie=True, month="December",
                                year=2026) == "telugu movie album December 2026"
    assert language_album_query("punjabi", movie=True, month="December",
                                year=2026) == "punjabi movie album December 2026"


# --------------------------- featured-albums ----------------------------- #
def test_featured_albums_filters_to_official(tmp_path):
    public = RecordingPublic()
    data = make_client(tmp_path, public).get("/api/featured-albums").json()
    assert [a["id"] for a in data["albums"]] == ["MPREofficial"]
    assert data["albums"][0]["artists"][0]["id"] == "UC1"
    assert public.calls and all(c["filter"] == "albums" for c in public.calls)
    assert all("hits" not in c["q"] for c in public.calls)


def test_featured_albums_personalized_params(tmp_path):
    public = RecordingPublic(results=[OFFICIAL])
    data = make_client(tmp_path, public).get(
        "/api/featured-albums",
        params={"languages": "telugu, Tamil", "artists": "Anirudh, Arijit Singh"}).json()
    # only the requested catalogues/artists are searched
    assert [c["q"] for c in public.calls] == [
        "telugu movie album", "tamil movie album",
        "Anirudh album", "Arijit Singh album"]
    assert all(c["filter"] == "albums" for c in public.calls)
    assert data["languages"] == ["Telugu", "Tamil"]
    assert data["artists"] == ["Anirudh", "Arijit Singh"]
    assert data["queries"] == [c["q"] for c in public.calls]
    assert [a["id"] for a in data["albums"]] == ["MPREofficial"]  # deduped


def test_featured_albums_artists_only_and_empty_params(tmp_path):
    public = RecordingPublic(results=[OFFICIAL])
    c = make_client(tmp_path, public)
    c.get("/api/featured-albums", params={"artists": "Anirudh"})
    assert [call["q"] for call in public.calls] == ["Anirudh album"]
    public.calls.clear()
    c.get("/api/featured-albums", params={"languages": " , ", "artists": ""})
    assert len(public.calls) > 1  # blank params fall back to defaults


def test_featured_albums_partial_failure_degrades(tmp_path):
    public = RecordingPublic(results=[OFFICIAL],
                             fail_queries={"telugu movie album"})
    r = make_client(tmp_path, public).get(
        "/api/featured-albums", params={"languages": "telugu,tamil"})
    assert r.status_code == 200
    assert [a["id"] for a in r.json()["albums"]] == ["MPREofficial"]

    failing = RecordingPublic(fail_queries={"telugu movie album"})
    r = make_client(tmp_path, failing).get(
        "/api/featured-albums", params={"languages": "telugu"})
    assert r.status_code == 502


# ----------------------------- movie-hits -------------------------------- #
def test_movie_hits_defaults_filtered_official_only(tmp_path):
    public = RecordingPublic()
    data = make_client(tmp_path, public).get("/api/movie-hits").json()
    assert [s["language"] for s in data["sections"]] == [
        "Bollywood", "Telugu", "Tamil"]
    assert [a["id"] for a in data["albums"]] == ["MPREofficial"]  # deduped flat
    assert all([a["id"] for a in s["albums"]] == ["MPREofficial"]
               for s in data["sections"])  # each section keeps its own hits
    assert data["playlists"] == []
    assert all(s["playlists"] == [] for s in data["sections"])
    assert public.calls and all(c["filter"] == "albums" for c in public.calls)
    for call, lang in zip(public.calls, ["bollywood", "telugu", "tamil"]):
        assert call["q"] == (f"{lang} movie album "
                             f"{data['month']} {data['year']}")


def test_movie_hits_personalized_params(tmp_path):
    public = RecordingPublic(results=[OFFICIAL])
    data = make_client(tmp_path, public).get(
        "/api/movie-hits",
        params={"languages": "malayalam,telugu", "artists": "Anirudh"}).json()
    assert [c["q"] for c in public.calls] == [
        f"malayalam movie album {data['month']} {data['year']}",
        f"telugu movie album {data['month']} {data['year']}",
        "Anirudh album"]
    assert data["languages"] == ["Malayalam", "Telugu"]
    assert data["artists"] == ["Anirudh"]
    assert [s.get("artist") for s in data["sections"]] == [None, None, "Anirudh"]
    assert [a["id"] for a in data["albums"]] == ["MPREofficial"]


def test_movie_hits_legacy_language_param_still_works(tmp_path):
    public = RecordingPublic(results=[OFFICIAL])
    data = make_client(tmp_path, public).get(
        "/api/movie-hits", params={"language": "telugu"}).json()
    assert [s["language"] for s in data["sections"]] == ["Telugu"]
    assert len(public.calls) == 1 and public.calls[0]["filter"] == "albums"


def test_movie_hits_all_filtered_out_is_empty_not_error(tmp_path):
    public = RecordingPublic(
        results=[album("MPREjunk", "Best of 2024")],
        fail_queries=set())  # searches succeed, everything is filtered
    r = make_client(tmp_path, public).get(
        "/api/movie-hits", params={"languages": "telugu"})
    assert r.status_code == 200 and r.json()["albums"] == []
