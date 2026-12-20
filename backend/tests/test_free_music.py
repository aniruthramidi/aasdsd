"""Free Music sources: mocked upstream, no network, no real keys."""
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.free_music import FreeMusicClient, normalize_track  # noqa: E402
from app.main import create_app  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

ENV_KEYS = ("OPENVERSE_CLIENT_ID", "OPENVERSE_CLIENT_SECRET",
            "FREESOUND_API_KEY", "NAPSTER_API_KEY",
            "SEVENDIGITAL_API_KEY", "SEVENDIGITAL_API_SECRET")


def make_fetch(routes):
    """routes: list of (url_substring, status, payload). Records calls."""
    calls = []

    def fetch(url, headers=None, data=None, method="GET"):
        calls.append({"url": url, "headers": headers or {},
                      "data": data, "method": method})
        for needle, status, payload in routes:
            if needle in url:
                return status, payload
        return 404, {"detail": "no mock route"}

    return fetch, calls


OPENVERSE_PAYLOAD = {"results": [{
    "id": "ov-1", "title": "Blue Jazz", "creator": "Jane Doe",
    "url": "https://cdn.example/blue.mp3", "duration": 181000,
    "license": "by", "license_version": "4.0",
    "license_url": "https://creativecommons.org/licenses/by/4.0/",
    "foreign_landing_url": "https://example.org/blue",
    "thumbnail": "https://cdn.example/blue.jpg",
    "attribution": '"Blue Jazz" by Jane Doe is licensed under CC BY 4.0',
}, {"id": "ov-2", "title": "No audio", "creator": "X"}]}

ARCHIVE_SEARCH = {"response": {"docs": [
    {"identifier": "item-cc", "title": "CC Album", "creator": "Archive Artist",
     "licenseurl": "http://creativecommons.org/licenses/by-nc/3.0/"},
    {"identifier": "item-nolicense", "title": "Mystery", "creator": "Y"},
]}}
ARCHIVE_META_CC = {"metadata": {"title": "CC Album",
                                "licenseurl":
                                "http://creativecommons.org/licenses/by-nc/3.0/"},
                   "files": [
                       {"name": "cover.jpg", "size": "100"},
                       {"name": "Track One.mp3", "size": "5000000",
                        "length": "201.5"},
                       {"name": "Track Two.ogg", "size": "4000000",
                        "length": "180"}]}
ARCHIVE_META_NOLICENSE = {"metadata": {"title": "Mystery"},
                          "files": [{"name": "song.mp3", "size": "10"}]}

CCMIXTER_PAYLOAD = [{
    "upload_id": 42, "upload_name": "Remix Me", "user_real_name": "Mixer",
    "license_name": "Attribution Noncommercial (4.0)",
    "license_url": "https://creativecommons.org/licenses/by-nc/4.0/",
    "file_page_url": "https://ccmixter.org/files/Mixer/42",
    "files": [
        {"download_url": "https://ccmixter.org/content/Mixer/remix.flac",
         "file_format_info": {"ps": "3:10"}},
        {"download_url": "https://ccmixter.org/content/Mixer/remix.mp3",
         "file_format_info": {"ps": "3:01"}},
    ]}]

FREESOUND_PAYLOAD = {"results": [{
    "id": 7, "name": "Rain loop", "username": "fieldrec",
    "duration": 62.5,
    "license": "http://creativecommons.org/publicdomain/zero/1.0/",
    "previews": {"preview-hq-mp3": "https://freesound.org/preview.mp3"},
    "images": {"waveform_m": "https://freesound.org/wave.png"},
    "url": "https://freesound.org/people/fieldrec/sounds/7/"}]}

NAPSTER_PAYLOAD = {"search": {"data": {"tracks": [{
    "id": "tra.1", "name": "Licensed Song", "artistName": "Star",
    "albumName": "Album", "albumId": "alb.1", "playbackSeconds": 200,
    "previewURL": "https://napster.example/preview.mp3",
    "href": "https://api.napster.com/v2.2/tracks/tra.1"}]}}}

SEVENDIGITAL_XML = """<?xml version="1.0"?>
<response><searchResults><searchResult><track id="99">
<title>Shop Song</title><duration>190</duration>
<artist><name>Shop Artist</name></artist>
<release><title>Shop Album</title><image>https://img.example/a.jpg</image>
</release></track></searchResult></searchResults></response>"""


class FreeMusicClientTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {}, clear=False)
        self.env.start()
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        self.addCleanup(self.env.stop)

    def test_normalize_requires_audio_for_cc_sources(self):
        self.assertIsNone(normalize_track(
            source="openverse", raw_id="1", title="T", artist="A",
            audio_url=None))
        track = normalize_track(
            source="7digital", raw_id="1", title="T", artist="A",
            audio_url=None, preview_only=True)
        self.assertFalse(track["playable"])
        self.assertTrue(track["previewOnly"])

    def test_openverse_anonymous_and_license(self):
        fetch, calls = make_fetch([("api.openverse.org/v1/audio",
                                    200, OPENVERSE_PAYLOAD)])
        result = FreeMusicClient(fetch).search("openverse", "jazz", 10)
        self.assertIsNone(result["error"])
        self.assertEqual(len(result["results"]), 1)
        track = result["results"][0]
        self.assertEqual(track["id"], "openverse:ov-1")
        self.assertEqual(track["license"], "CC BY 4.0")
        self.assertEqual(track["durationMs"], 181000)
        self.assertTrue(track["playable"])
        self.assertNotIn("Authorization", calls[0]["headers"])

    def test_openverse_rejects_unknown_license_and_requests_allowed_licenses(self):
        row = dict(OPENVERSE_PAYLOAD["results"][0], license="all-rights-reserved")
        fetch, calls = make_fetch([("api.openverse.org/v1/audio", 200,
                                    {"results": [row]})])
        result = FreeMusicClient(fetch).search("openverse", "jazz", 10)
        self.assertEqual(result["results"], [])
        self.assertIn("license=", calls[0]["url"])
        self.assertNotIn("sampling", calls[0]["url"])

    def test_openverse_oauth_when_env_set(self):
        os.environ["OPENVERSE_CLIENT_ID"] = "cid"
        os.environ["OPENVERSE_CLIENT_SECRET"] = "shh-secret"
        fetch, calls = make_fetch([
            ("auth_tokens/token", 200,
             {"access_token": "tok123", "expires_in": 3600}),
            ("api.openverse.org/v1/audio", 200, OPENVERSE_PAYLOAD)])
        result = FreeMusicClient(fetch).search("openverse", "jazz", 10)
        self.assertEqual(len(result["results"]), 1)
        audio_call = [c for c in calls if "/audio" in c["url"]][0]
        self.assertEqual(audio_call["headers"]["Authorization"],
                         "Bearer tok123")
        self.assertNotIn("shh-secret", str(result))

    def test_archive_filters_unlicensed_and_picks_mp3(self):
        fetch, _ = make_fetch([
            ("advancedsearch", 200, ARCHIVE_SEARCH),
            ("metadata/item-cc", 200, ARCHIVE_META_CC),
            ("metadata/item-nolicense", 200, ARCHIVE_META_NOLICENSE)])
        result = FreeMusicClient(fetch).search("archive", "jazz", 10)
        self.assertEqual(len(result["results"]), 1)
        track = result["results"][0]
        self.assertEqual(track["license"], "CC BY-NC 3.0")
        self.assertTrue(track["audioUrl"].endswith("Track%20One.mp3"))
        self.assertEqual(track["duration"], 201.5)

    def test_musopen_does_not_infer_license_from_collection(self):
        search = {"response": {"docs": [{
            "identifier": "musopen-unknown", "title": "Unknown recording"}]}}
        meta = {"metadata": {"title": "Unknown recording"},
                "files": [{"name": "recording.mp3", "size": "100"}]}
        fetch, _ = make_fetch([("advancedsearch", 200, search),
                               ("metadata/musopen-unknown", 200, meta)])
        result = FreeMusicClient(fetch).search("musopen", "recording", 10)
        self.assertEqual(result["results"], [])

    def test_musopen_labels_public_domain(self):
        search = {"response": {"docs": [{
            "identifier": "musopen-chopin", "title": "MUSOPEN: Chopin",
            "licenseurl":
            "http://creativecommons.org/publicdomain/zero/1.0/"}]}}
        meta = {"metadata": {"title": "MUSOPEN: Chopin",
                             "licenseurl":
                             "http://creativecommons.org/publicdomain/zero/1.0/"},
                "files": [{"name": "Nocturne.mp3", "size": "100",
                           "length": "300"}]}
        fetch, calls = make_fetch([("advancedsearch", 200, search),
                                   ("metadata/musopen-chopin", 200, meta)])
        result = FreeMusicClient(fetch).search("musopen", "chopin", 10)
        track = result["results"][0]
        self.assertEqual(track["source"], "musopen")
        self.assertIn("CC0", track["license"])
        self.assertIn("collection%3Amusopen", calls[0]["url"])

    def test_ccmixter_prefers_mp3_and_parses_duration(self):
        fetch, _ = make_fetch([("ccmixter.org/api/query", 200,
                                CCMIXTER_PAYLOAD)])
        result = FreeMusicClient(fetch).search("ccmixter", "remix", 10)
        track = result["results"][0]
        self.assertTrue(track["audioUrl"].endswith("remix.mp3"))
        self.assertEqual(track["duration"], 181.0)
        self.assertIn("Noncommercial", track["license"])

    def test_ccmixter_rejects_unverified_license_url(self):
        row = dict(CCMIXTER_PAYLOAD[0],
                   license_url="https://example.org/terms")
        fetch, _ = make_fetch([("ccmixter.org/api/query", 200, [row])])
        result = FreeMusicClient(fetch).search("ccmixter", "remix", 10)
        self.assertEqual(result["results"], [])

    def test_freesound_disabled_without_key_no_call(self):
        fetch, calls = make_fetch([])
        client = FreeMusicClient(fetch)
        result = client.search("freesound", "rain", 10)
        self.assertEqual(result["results"], [])
        self.assertIn("FREESOUND_API_KEY", result["error"])
        self.assertEqual(calls, [])
        self.assertFalse(client.status()["freesound"]["configured"])

    def test_freesound_with_key_uses_token_header(self):
        os.environ["FREESOUND_API_KEY"] = "fs-key"
        fetch, calls = make_fetch([("freesound.org/apiv2", 200,
                                    FREESOUND_PAYLOAD)])
        result = FreeMusicClient(fetch).search("freesound", "rain", 10)
        track = result["results"][0]
        self.assertIn("CC0", track["license"])
        self.assertEqual(calls[0]["headers"]["Authorization"],
                         "Token fs-key")
        self.assertNotIn("fs-key", str(result))

    def test_freesound_rejects_unverified_license_url(self):
        os.environ["FREESOUND_API_KEY"] = "fs-key"
        row = dict(FREESOUND_PAYLOAD["results"][0],
                   license="https://example.org/terms")
        fetch, _ = make_fetch([("freesound.org/apiv2", 200,
                                {"results": [row]})])
        result = FreeMusicClient(fetch).search("freesound", "rain", 10)
        self.assertEqual(result["results"], [])

    def test_napster_disabled_then_preview_only(self):
        fetch, calls = make_fetch([("api.napster.com", 200, NAPSTER_PAYLOAD)])
        client = FreeMusicClient(fetch)
        disabled = client.search("napster", "song", 10)
        self.assertIn("NAPSTER_API_KEY", disabled["error"])
        self.assertEqual(calls, [])
        os.environ["NAPSTER_API_KEY"] = "nap-key"
        result = FreeMusicClient(fetch).search("napster", "song", 10)
        track = result["results"][0]
        self.assertTrue(track["previewOnly"])
        self.assertIn("Licensed preview", track["license"])
        self.assertNotIn("nap-key", str(result))

    def test_sevendigital_disabled_then_metadata_only_xml(self):
        fetch, calls = make_fetch([("api.7digital.com", 200,
                                    SEVENDIGITAL_XML)])
        disabled = FreeMusicClient(fetch).search("7digital", "song", 10)
        self.assertIn("SEVENDIGITAL_API_KEY", disabled["error"])
        self.assertEqual(calls, [])
        os.environ["SEVENDIGITAL_API_KEY"] = "7d-key"
        os.environ["SEVENDIGITAL_API_SECRET"] = "7d-secret"
        result = FreeMusicClient(fetch).search("7digital", "song", 10)
        track = result["results"][0]
        self.assertEqual(track["title"], "Shop Song")
        self.assertIsNone(track["audioUrl"])  # never fake playback
        self.assertFalse(track["playable"])
        self.assertIn("oauth_signature=", calls[0]["url"])
        self.assertNotIn("7d-secret", calls[0]["url"] + str(result))

    def test_search_all_merges_and_reports_errors(self):
        fetch, _ = make_fetch([
            ("api.openverse.org", 429, {"detail": "throttled"}),
            ("advancedsearch", 200, ARCHIVE_SEARCH),
            ("metadata/item-cc", 200, ARCHIVE_META_CC),
            ("metadata/item-nolicense", 200, ARCHIVE_META_NOLICENSE),
            ("ccmixter.org", 200, CCMIXTER_PAYLOAD)])
        result = FreeMusicClient(fetch).search_all("jazz", 10)
        sources = {t["source"] for t in result["results"]}
        # Musopen reuses the Archive mocks, so it contributes too.
        self.assertEqual(sources, {"archive", "ccmixter", "musopen"})
        self.assertIn("openverse", result["errors"])
        self.assertIn("freesound", result["errors"])  # disabled, no key
        self.assertNotIn("napster", result["sources"])  # unconfigured

    def test_cache_avoids_repeat_upstream(self):
        fetch, calls = make_fetch([("ccmixter.org", 200, CCMIXTER_PAYLOAD)])
        client = FreeMusicClient(fetch)
        client.search("ccmixter", "remix", 5)
        client.search("ccmixter", "remix", 5)
        self.assertEqual(len(calls), 1)


class FreeMusicRouteTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {}, clear=False)
        self.env.start()
        for key in ENV_KEYS:
            os.environ.pop(key, None)
        self.addCleanup(self.env.stop)
        fetch, _ = make_fetch([("ccmixter.org", 200, CCMIXTER_PAYLOAD)])
        app = create_app()
        app.state.free_music_client_factory = \
            lambda: FreeMusicClient(fetch)
        self.client = TestClient(app)

    def test_status_and_health(self):
        status = self.client.get("/api/free-music/status").json()
        self.assertTrue(status["sources"]["archive"]["available"])
        self.assertFalse(status["sources"]["freesound"]["configured"])
        self.assertFalse(status["sources"]["napster"]["configured"])
        health = self.client.get("/api/health").json()
        self.assertTrue(health["archiveConfigured"])
        self.assertTrue(health["musopenConfigured"])
        self.assertFalse(health["freesoundConfigured"])
        self.assertFalse(health["sevendigitalConfigured"])
        self.assertIn("freeMusic", health)

    def test_expo_web_development_origin_can_call_api(self):
        response = self.client.options(
            "/api/free-music/search",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get("access-control-allow-origin"),
                         "http://localhost:3000")
        self.assertEqual(response.headers.get("access-control-allow-credentials"),
                         "true")

    def test_search_routes(self):
        body = self.client.get(
            "/api/free-music/search",
            params={"source": "ccmixter", "q": "remix"}).json()
        self.assertEqual(body["results"][0]["source"], "ccmixter")
        body = self.client.get(
            "/api/free-music/ccmixter/search",
            params={"q": "remix"}).json()
        self.assertEqual(len(body["results"]), 1)
        disabled = self.client.get(
            "/api/free-music/freesound/search",
            params={"q": "rain"}).json()
        self.assertIn("FREESOUND_API_KEY", disabled["error"])
        self.assertEqual(self.client.get(
            "/api/free-music/search",
            params={"source": "bogus"}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
