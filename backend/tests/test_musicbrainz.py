"""MusicBrainz client + endpoints. All network is mocked (fake fetch /
fake client); rate limiting and cache TTL use an injected fake clock."""
import os, sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
for var in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "DISCORD_CLIENT_ID",
            "DISCORD_CLIENT_SECRET", "DISCORD_REDIRECT_URI"):
    os.environ.pop(var, None)

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.musicbrainz import (USER_AGENT, MusicBrainzClient, MusicBrainzError,
                             lucene_escape, name_similarity)

ARTIST_MBID = "11111111-1111-1111-1111-111111111111"
RELEASE_MBID = "22222222-2222-2222-2222-222222222222"
RECORDING_MBID = "33333333-3333-3333-3333-333333333333"
GROUP_MBID = "44444444-4444-4444-4444-444444444444"

ARTIST_RAW = {
    "id": ARTIST_MBID, "name": "Arijit Singh", "sort-name": "Singh, Arijit",
    "type": "Person", "gender": "Male", "country": "IN", "score": 100,
    "area": {"name": "India"}, "begin-area": {"name": "Murshidabad"},
    "disambiguation": "Indian playback singer",
    "life-span": {"begin": "1987-04-25", "end": None, "ended": False},
    "aliases": [{"name": "Arijit Singh", "locale": "en"},
                {"name": "अरिजीत सिंह"}],
    "genres": [{"name": "bollywood", "count": 5},
               {"name": "filmi", "count": 9}],
    "tags": [{"name": "playback singer", "count": 3}],
}
# Same upstream score, worse name match: best-match must prefer the exact
# artist even though the tribute act is listed first.
TRIBUTE_RAW = {"id": "99999999-9999-9999-9999-999999999999",
               "name": "Arijit Singh Tribute", "score": 100, "type": "Group"}
RELEASE_RAW = {
    "id": RELEASE_MBID, "title": "Aashiqui 2", "date": "2013-04-06",
    "country": "IN", "status": "Official", "barcode": "8901234567890",
    "packaging": "Jewel Case", "score": 100,
    "release-group": {"id": GROUP_MBID, "title": "Aashiqui 2",
                      "primary-type": "Album",
                      "secondary-types": ["Soundtrack"]},
    "artist-credit": [{"name": "Arijit Singh", "joinphrase": "",
                       "artist": {"id": ARTIST_MBID, "name": "Arijit Singh"}}],
    "genres": [{"name": "bollywood", "count": 2}],
    "tags": [{"name": "soundtrack", "count": 4}],
}
RECORDING_RAW = {
    "id": RECORDING_MBID, "title": "Tum Hi Ho",
    "first-release-date": "2013-04-06", "length": 262000, "score": 100,
    "artist-credit": [{"name": "Arijit Singh", "joinphrase": "",
                       "artist": {"id": ARTIST_MBID, "name": "Arijit Singh"}}],
    "genres": [{"name": "bollywood", "count": 1}], "tags": [],
    "relations": [
        {"type": "producer", "artist": {"id": "55555555-5555-5555-5555-555555555555",
                                        "name": "Mithoon"}},
        {"type": "instrument", "attributes": ["guitar"],
         "artist": {"id": "66666666-6666-6666-6666-666666666666",
                    "name": "Session Player"}},
        {"type": "wikipedia", "url": {"resource": "https://example.test"}},
    ],
}
GROUP_RAW = {
    "id": GROUP_MBID, "title": "Aashiqui 2", "score": 98,
    "primary-type": "Album", "secondary-types": ["Soundtrack"],
    "first-release-date": "2013-04-06",
    "artist-credit": RELEASE_RAW["artist-credit"], "tags": [],
}


class FakeClock:
    def __init__(self):
        self.now = 1000.0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds

    def advance(self, seconds):
        self.now += seconds


class FakeFetch:
    """fetch(url, headers) -> (status, json, headers), MusicBrainz-shaped."""

    def __init__(self, clock=None, artist_score=100, fail=False,
                 include_tribute=True):
        self.clock = clock
        self.artist_score = artist_score
        self.fail = fail
        self.include_tribute = include_tribute
        self.calls = []  # (url, headers, time)

    @property
    def urls(self):
        return [c[0] for c in self.calls]

    def queries(self):
        return [parse_qs(urlparse(u).query).get("query", [None])[0]
                for u in self.urls]

    def __call__(self, url, headers):
        self.calls.append((url, headers,
                           self.clock() if self.clock else None))
        if self.fail:
            raise ConnectionError("Remote end closed connection")
        path = urlparse(url).path
        artist = {**ARTIST_RAW, "score": self.artist_score}
        if path == "/ws/2/artist/":
            artists = ([TRIBUTE_RAW] if self.include_tribute else []) + [artist]
            return 200, {"count": len(artists), "artists": artists}, {}
        if path == f"/ws/2/artist/{ARTIST_MBID}":
            raw = {k: v for k, v in ARTIST_RAW.items() if k != "score"}
            return 200, raw, {}
        if path == "/ws/2/release/":
            return 200, {"count": 1, "releases": [RELEASE_RAW]}, {}
        if path == f"/ws/2/release/{RELEASE_MBID}":
            raw = {k: v for k, v in RELEASE_RAW.items() if k != "score"}
            return 200, raw, {}
        if path == "/ws/2/recording/":
            return 200, {"count": 1, "recordings": [RECORDING_RAW]}, {}
        if path == f"/ws/2/recording/{RECORDING_MBID}":
            raw = {k: v for k, v in RECORDING_RAW.items() if k != "score"}
            return 200, raw, {}
        if path == "/ws/2/release-group/":
            return 200, {"count": 1, "release-groups": [GROUP_RAW]}, {}
        if "/ws/2/" in path:  # unknown MBID lookup
            return 404, {"error": "Not Found"}, {}
        raise AssertionError(f"unexpected MusicBrainz URL {url}")


def make_client(fetch=None, clock=None, **kw):
    clock = clock or FakeClock()
    fetch = fetch or FakeFetch(clock)
    return MusicBrainzClient(fetch=fetch, clock=clock, sleep=clock.sleep,
                             **kw), fetch, clock


# ------------------------------- client ---------------------------------- #
def test_search_normalization_all_types_and_headers():
    client, fetch, _ = make_client()
    artists = client.search("Arijit Singh", entity_type="artist", limit=5)
    exact = next(a for a in artists if a["mbid"] == ARTIST_MBID)
    assert exact == {
        "entityType": "artist", "mbid": ARTIST_MBID, "name": "Arijit Singh",
        "sortName": "Singh, Arijit", "type": "Person", "gender": "Male",
        "country": "IN", "area": "India", "beginArea": "Murshidabad",
        "disambiguation": "Indian playback singer",
        "genres": ["filmi", "bollywood"],  # most-voted first
        "tags": ["playback singer"],
        "lifeSpan": {"begin": "1987-04-25", "end": None, "ended": False},
        "aliases": ["Arijit Singh", "अरिजीत सिंह"],
        "score": 100, "verified": True}

    release = client.search("Aashiqui 2", entity_type="release")[0]
    assert release["primaryType"] == "Album"
    assert release["secondaryTypes"] == ["Soundtrack"]
    assert release["artistCredit"] == "Arijit Singh"
    assert release["date"] == "2013-04-06" and release["barcode"]
    assert release["score"] == 100

    recording = client.search("Tum Hi Ho", entity_type="recording")[0]
    assert recording["lengthMs"] == 262000
    assert recording["firstReleaseDate"] == "2013-04-06"
    assert {"mbid": ARTIST_MBID, "name": "Arijit Singh", "role": "artist"} \
        in recording["credits"]

    group = client.search("Aashiqui 2", entity_type="release-group")[0]
    assert group["entityType"] == "release-group"
    assert group["firstReleaseDate"] == "2013-04-06"
    assert group["primaryType"] == "Album"

    for url, headers, _ in fetch.calls:
        assert url.startswith("https://musicbrainz.org/ws/2/")
        assert parse_qs(urlparse(url).query)["fmt"] == ["json"]
        assert headers["User-Agent"] == USER_AGENT == \
            "Tunely/1.0 (https://github.com/aniruthramidi/tunely)"
    assert parse_qs(urlparse(fetch.urls[0]).query)["limit"] == ["5"]

    with pytest.raises(ValueError):
        client.search("x", entity_type="label")


def test_lookups_normalized_and_404_is_none():
    client, fetch, _ = make_client()
    artist = client.get_artist(ARTIST_MBID)
    assert artist["name"] == "Arijit Singh"
    assert artist["score"] is None and artist["verified"] is True
    assert parse_qs(urlparse(fetch.urls[-1]).query)["inc"] == \
        ["aliases+genres+tags"]

    recording = client.get_recording(RECORDING_MBID)
    roles = {(c["name"], c["role"]) for c in recording["credits"]}
    assert ("Arijit Singh", "artist") in roles
    assert ("Mithoon", "producer") in roles
    assert ("Session Player", "instrument (guitar)") in roles
    assert "artist-rels" in parse_qs(urlparse(fetch.urls[-1]).query)["inc"][0]

    release = client.get_release(RELEASE_MBID)
    assert release["title"] == "Aashiqui 2" and release["score"] is None

    assert client.get_artist("00000000-0000-0000-0000-000000000000") is None
    assert client.artist_by_name("Arijit Singh")["mbid"] == ARTIST_MBID


def test_cache_hits_and_ttl_expiry():
    client, fetch, clock = make_client()
    first = client.search("Arijit Singh")
    second = client.search("Arijit Singh")
    assert first == second and len(fetch.calls) == 1  # one upstream call
    client.search("Arijit Singh", limit=5)  # different URL -> new call
    assert len(fetch.calls) == 2
    clock.advance(6 * 60 * 60 + 1)  # past the 6h TTL
    client.search("Arijit Singh")
    assert len(fetch.calls) == 3


def test_rate_limit_spacing_with_fake_clock():
    clock = FakeClock()
    fetch = FakeFetch(clock)
    client, _, _ = make_client(fetch=fetch, clock=clock)
    for q in ("one", "two", "three"):
        client.search(q)
    times = [c[2] for c in fetch.calls]
    assert times[1] - times[0] >= 1.1
    assert times[2] - times[1] >= 1.1
    assert clock.sleeps == pytest.approx([1.1, 1.1])


def test_503_retry_after_respected_and_capped():
    clock = FakeClock()
    responses = [(503, {"error": "rate limited"}, {"Retry-After": "2"}),
                 (200, {"artists": [ARTIST_RAW]}, {})]
    client = MusicBrainzClient(fetch=lambda u, h: responses.pop(0),
                               clock=clock, sleep=clock.sleep)
    assert client.search("Arijit Singh")[0]["mbid"] == ARTIST_MBID
    assert clock.sleeps == [2.0]  # honoured, no extra rate-limit sleep

    clock = FakeClock()
    calls = []
    def always_503(url, headers):
        calls.append(url)
        return 503, {"error": "rate limited"}, {"Retry-After": "999"}
    client = MusicBrainzClient(fetch=always_503, clock=clock,
                               sleep=clock.sleep)
    with pytest.raises(MusicBrainzError) as exc:
        client.search("x")
    assert exc.value.status == 503 and exc.value.retry_after == 10.0
    assert clock.sleeps == [10.0]  # capped, not 999
    assert len(calls) == 2  # one retry, then give up


def test_upstream_errors_raise_musicbrainz_error():
    client, _, _ = make_client(fetch=FakeFetch(fail=True))
    with pytest.raises(MusicBrainzError):
        client.search("x")
    client = MusicBrainzClient(
        fetch=lambda u, h: (500, {"error": "boom"}, {}),
        clock=FakeClock(), sleep=lambda s: None)
    with pytest.raises(MusicBrainzError) as exc:
        client.search("x")
    assert exc.value.status == 500 and "boom" in str(exc.value)


# ------------------------------- enrich ---------------------------------- #
def test_enrich_best_match_verified_and_lucene_queries():
    client, fetch, _ = make_client()
    out = client.enrich(artist="Arijit Singh", album="Aashiqui 2",
                        track="Tum Hi Ho")
    assert out["source"] == "musicbrainz" and out["error"] is None
    # Exact artist wins over the same-score tribute act; verified needs
    # score >= 90 AND a close name match.
    assert out["artist"]["mbid"] == ARTIST_MBID
    assert out["artist"]["verified"] is True
    assert out["release"]["mbid"] == RELEASE_MBID
    assert out["recording"]["mbid"] == RECORDING_MBID
    assert fetch.queries() == [
        'artist:"Arijit Singh"',
        'release:"Aashiqui 2" AND artist:"Arijit Singh"',
        'recording:"Tum Hi Ho" AND artist:"Arijit Singh" '
        'AND release:"Aashiqui 2"']


def test_enrich_verified_false_below_score_90():
    clock = FakeClock()
    # Exact-name artist at score 80 (no tribute act to outrank it):
    # matched, but not verified.
    client, _, _ = make_client(
        fetch=FakeFetch(clock, artist_score=80, include_tribute=False),
        clock=clock)
    out = client.enrich(artist="Arijit Singh")
    assert out["artist"]["mbid"] == ARTIST_MBID
    assert out["artist"]["verified"] is False
    assert out["release"] is None and out["recording"] is None


def test_enrich_degrades_on_upstream_failure():
    client, _, _ = make_client(fetch=FakeFetch(fail=True))
    out = client.enrich(artist="Arijit Singh", album="Aashiqui 2",
                        track="Tum Hi Ho")
    assert out["artist"] is None and out["release"] is None
    assert out["recording"] is None and out["error"]
    with pytest.raises(ValueError):
        client.enrich()


def test_lucene_escape_and_similarity():
    assert lucene_escape('a "b" + c: d/e') == r'a \"b\" \+ c\: d\/e'
    assert name_similarity("Beyoncé", "beyonce") == 1.0
    assert name_similarity("Arijit Singh", "Someone Else") < 0.55


# ------------------------------ endpoints -------------------------------- #
class FakeMBClient:
    def __init__(self, error=None):
        self.error = error
        self.calls = []

    def _maybe_raise(self):
        if self.error:
            raise self.error

    def search(self, q, entity_type="artist", limit=10):
        self.calls.append(("search", q, entity_type, limit))
        self._maybe_raise()
        return [{"entityType": entity_type, "mbid": ARTIST_MBID,
                 "name": q, "score": 100, "verified": True}]

    def artist_by_name(self, name):
        self.calls.append(("artist_by_name", name))
        self._maybe_raise()
        return {"mbid": ARTIST_MBID, "name": name, "verified": True} \
            if name == "Arijit Singh" else None

    def get_artist(self, mbid):
        self._maybe_raise()
        return {"mbid": mbid, "name": "Arijit Singh", "verified": True} \
            if mbid == ARTIST_MBID else None

    def get_release(self, mbid):
        self._maybe_raise()
        return {"mbid": mbid, "title": "Aashiqui 2"} \
            if mbid == RELEASE_MBID else None

    def get_recording(self, mbid):
        self._maybe_raise()
        return {"mbid": mbid, "title": "Tum Hi Ho", "credits": []} \
            if mbid == RECORDING_MBID else None

    def enrich(self, artist=None, album=None, track=None):
        self.calls.append(("enrich", artist, album, track))
        self._maybe_raise()
        return {"source": "musicbrainz",
                "artist": {"mbid": ARTIST_MBID, "verified": True}
                if artist else None,
                "release": {"mbid": RELEASE_MBID} if album else None,
                "recording": {"mbid": RECORDING_MBID} if track else None,
                "error": None}


def make_api(tmp_path, mb=None):
    app = create_app(data_dir=tmp_path)
    mb = mb or FakeMBClient()
    app.state.musicbrainz_client_factory = lambda: mb
    return TestClient(app, raise_server_exceptions=False), mb


def test_endpoint_shapes(tmp_path):
    c, mb = make_api(tmp_path)
    assert c.get("/api/health").json()["musicbrainzConfigured"] is True

    data = c.get("/api/musicbrainz/search",
                 params={"q": "Arijit Singh"}).json()
    assert data == {"query": "Arijit Singh", "type": "artist",
                    "source": "musicbrainz",
                    "results": [{"entityType": "artist", "mbid": ARTIST_MBID,
                                 "name": "Arijit Singh", "score": 100,
                                 "verified": True}]}
    data = c.get("/api/musicbrainz/search",
                 params={"q": "x", "type": "release-group",
                         "limit": 25}).json()
    assert data["type"] == "release-group"
    assert mb.calls[-1] == ("search", "x", "release-group", 25)
    assert c.get("/api/musicbrainz/search",
                 params={"q": "x", "type": "label"}).status_code == 422
    assert c.get("/api/musicbrainz/search",
                 params={"q": "x", "limit": 26}).status_code == 422
    assert c.get("/api/musicbrainz/search").status_code == 422

    assert c.get(f"/api/musicbrainz/artist/{ARTIST_MBID}").json()["name"] \
        == "Arijit Singh"
    by_name = c.get("/api/musicbrainz/artist",
                    params={"name": "Arijit Singh"}).json()
    assert by_name["mbid"] == ARTIST_MBID
    assert c.get("/api/musicbrainz/artist",
                 params={"name": "Nobody"}).status_code == 404
    assert c.get(f"/api/musicbrainz/release/{RELEASE_MBID}").json()["title"] \
        == "Aashiqui 2"
    assert c.get(f"/api/musicbrainz/recording/{RECORDING_MBID}").json(
    )["title"] == "Tum Hi Ho"
    missing = "00000000-0000-0000-0000-000000000000"
    for kind in ("artist", "release", "recording"):
        assert c.get(f"/api/musicbrainz/{kind}/{missing}").status_code == 404

    data = c.get("/api/musicbrainz/enrich",
                 params={"artist": "Arijit Singh", "album": "Aashiqui 2",
                         "track": "Tum Hi Ho"}).json()
    assert data["source"] == "musicbrainz" and data["error"] is None
    assert data["artist"]["verified"] is True
    assert data["release"]["mbid"] == RELEASE_MBID
    assert data["recording"]["mbid"] == RECORDING_MBID
    assert c.get("/api/musicbrainz/enrich").status_code == 422


def test_enrich_endpoint_never_500s(tmp_path):
    c, _ = make_api(tmp_path, FakeMBClient(error=RuntimeError("upstream down")))
    r = c.get("/api/musicbrainz/enrich", params={"artist": "Arijit Singh"})
    assert r.status_code == 200
    data = r.json()
    assert data["artist"] is None and data["release"] is None
    assert data["recording"] is None and "upstream down" in data["error"]


def test_search_endpoint_maps_upstream_503(tmp_path):
    error = MusicBrainzError("rate limited", status=503, retry_after=4)
    c, _ = make_api(tmp_path, FakeMBClient(error=error))
    r = c.get("/api/musicbrainz/search", params={"q": "x"})
    assert r.status_code == 503
    assert r.headers["retry-after"] == "4"


def test_enrich_endpoint_with_real_client_mocked_fetch(tmp_path):
    clock = FakeClock()
    client, fetch, _ = make_client(clock=clock)
    c, _ = make_api(tmp_path, client)
    data = c.get("/api/musicbrainz/enrich",
                 params={"artist": "Arijit Singh",
                         "track": "Tum Hi Ho"}).json()
    assert data["error"] is None
    assert data["artist"]["verified"] is True
    assert data["recording"]["credits"][0]["name"] == "Arijit Singh"
    assert len(fetch.calls) == 2
