"""MusicAPI.ai AI song generation: client + /api/generate, all mocked.

Payloads mirror the verified Sonic API: POST /api/v1/sonic/create
(description mode {custom_mode:false, mv, gpt_description_prompt} or
custom mode {custom_mode:true, mv, prompt, title, tags}) -> {task_id};
GET /api/v1/sonic/task/{id} is 202 / {type:"not_ready"} while pending
and terminally {data:[{title, audio_url, ...}]} with status
pending/running/succeeded/failed.
"""
import os, sys
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.pop("MUSICAPI_KEY", None)

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.musicapi import (
    ALLOWED_MV, MAX_PROMPT_LENGTH, MAX_TAGS_LENGTH, MAX_TITLE_LENGTH,
    MusicAPIClient, MusicAPIError, MusicAPINotConfigured,
    musicapi_configured,
)

SONG = {
    "id": "clip-1", "title": "Neon Rain",
    "audio_url": "https://cdn.example/neon.mp3",
    "image_url": "https://cdn.example/neon.jpg",
    "duration": 187, "tags": "synthwave, rain",
    "lyrics": "neon rain on the window",
}


class FakeFetch:
    """fetch(method, url, headers, body) -> (status, json) from a queue
    of canned responses (last one repeats); records every call."""

    def __init__(self, *responses):
        self.calls = []  # [(method, url, headers, body)]
        self.responses = list(responses) or [(200, {"task_id": "task-1"})]

    def __call__(self, method, url, headers, body):
        self.calls.append((method, url, headers, body))
        if len(self.responses) > 1:
            return self.responses.pop(0)
        return self.responses[0]


@pytest.fixture(autouse=True)
def no_env_key(monkeypatch):
    monkeypatch.delenv("MUSICAPI_KEY", raising=False)


def make_client(fetch=None, **kwargs):
    return MusicAPIClient("test-key", fetch=fetch or FakeFetch(), **kwargs)


def make_http(tmp_path, client):
    app = create_app(data_dir=tmp_path)
    app.state.musicapi_client_factory = lambda: client
    return TestClient(app, raise_server_exceptions=False)


# --------------------------- not configured ------------------------------ #
def test_not_configured_status_and_zero_calls():
    fetch = FakeFetch()
    client = MusicAPIClient(fetch=fetch)  # key from env: absent
    assert musicapi_configured() is False
    assert client.configured is False
    status = client.status()
    assert status["source"] == "musicapi"
    assert status["configured"] is False and status["available"] is False
    assert "MUSICAPI_KEY" in status["reason"]
    with pytest.raises(MusicAPINotConfigured):
        client.create("a lofi song about rain")
    with pytest.raises(MusicAPINotConfigured):
        client.task("task-1")
    assert fetch.calls == []  # nothing was ever called


def test_env_key_configures_and_is_sent_as_bearer(monkeypatch):
    monkeypatch.setenv("MUSICAPI_KEY", "env-key")
    assert musicapi_configured() is True
    fetch = FakeFetch()
    client = MusicAPIClient(fetch=fetch)
    assert client.status() == {"source": "musicapi", "configured": True,
                               "available": True, "reason": None}
    client.create("a lofi song about rain")
    assert fetch.calls[0][2]["Authorization"] == "Bearer env-key"


# ------------------------------- create ---------------------------------- #
def test_create_description_mode_payload():
    fetch = FakeFetch((200, {"task_id": "task-1"}))
    out = make_client(fetch).create("  a lofi song about rain  ")
    assert out == {"taskId": "task-1", "status": "pending"}
    method, url, headers, body = fetch.calls[0]
    assert method == "POST"
    parsed = urlparse(url)
    assert parsed.scheme == "https" and parsed.netloc == "api.musicapi.ai"
    assert parsed.path == "/api/v1/sonic/create"
    assert headers["Authorization"] == "Bearer test-key"
    assert headers["Content-Type"] == "application/json"
    assert body == {"custom_mode": False, "mv": "sonic-v5",
                    "gpt_description_prompt": "a lofi song about rain"}


def test_create_custom_mode_explicit():
    fetch = FakeFetch((200, {"task_id": "task-2", "status": "running"}))
    out = make_client(fetch).create(
        "verse one\nchorus", tags="pop, upbeat", title="My Song",
        custom_mode=True, mv="sonic-v4-5")
    assert out == {"taskId": "task-2", "status": "running"}
    assert fetch.calls[0][3] == {
        "custom_mode": True, "mv": "sonic-v4-5",
        "prompt": "verse one\nchorus", "title": "My Song",
        "tags": "pop, upbeat"}


def test_create_title_and_tags_implies_custom_mode():
    fetch = FakeFetch()
    make_client(fetch).create("my lyrics", tags="rock", title="Title")
    assert fetch.calls[0][3]["custom_mode"] is True
    assert fetch.calls[0][3]["prompt"] == "my lyrics"
    assert "gpt_description_prompt" not in fetch.calls[0][3]


@pytest.mark.parametrize("kwargs", [{"title": "Only Title"},
                                    {"tags": "only, tags"}])
def test_create_title_or_tags_alone_stays_description_mode(kwargs):
    fetch = FakeFetch()
    make_client(fetch).create("a description", **kwargs)
    assert fetch.calls[0][3] == {
        "custom_mode": False, "mv": "sonic-v5",
        "gpt_description_prompt": "a description"}


@pytest.mark.parametrize("mv", ALLOWED_MV)
def test_create_mv_allowlist(mv):
    fetch = FakeFetch()
    make_client(fetch).create("x", mv=mv)
    assert fetch.calls[0][3]["mv"] == mv


def test_create_validation_no_call():
    fetch = FakeFetch()
    client = make_client(fetch)
    for call in (lambda: client.create("x", mv="sonic-v9"),
                 lambda: client.create(""),
                 lambda: client.create("   "),
                 lambda: client.create("x" * (MAX_PROMPT_LENGTH + 1)),
                 lambda: client.create("x", title="t" * (MAX_TITLE_LENGTH + 1)),
                 lambda: client.create("x", tags="t" * (MAX_TAGS_LENGTH + 1)),
                 lambda: client.task(""),
                 lambda: client.task("t" * 201)):
        with pytest.raises(ValueError):
            call()
    assert fetch.calls == []


def test_create_no_task_id_is_upstream_error():
    client = make_client(FakeFetch((200, {"message": "no credits"})))
    with pytest.raises(MusicAPIError) as excinfo:
        client.create("x")
    assert "no credits" in str(excinfo.value)


# -------------------------------- task ----------------------------------- #
def test_task_pending_202_and_not_ready():
    client = make_client(FakeFetch((202, None),
                                   (200, {"type": "not_ready"})))
    for _ in range(2):
        assert client.task("task-1") == {
            "taskId": "task-1", "status": "pending",
            "songs": [], "error": None}


def test_task_running():
    fetch = FakeFetch((200, {"task_id": "task-1", "status": "running",
                             "data": []}))
    out = make_client(fetch).task("task-1")
    assert out["status"] == "running" and out["songs"] == []
    method, url, headers, body = fetch.calls[0]
    assert method == "GET" and body is None
    assert urlparse(url).path == "/api/v1/sonic/task/task-1"
    assert headers["Authorization"] == "Bearer test-key"


def test_task_succeeded_songs_normalized():
    client = make_client(FakeFetch(
        (200, {"task_id": "task-1", "status": "succeeded",
               "data": [SONG, {**SONG, "id": "clip-2",
                               "title": "Second"}]})))
    out = client.task("task-1")
    assert out["taskId"] == "task-1" and out["status"] == "succeeded"
    assert out["error"] is None
    assert out["songs"][0] == {
        "id": "clip-1", "title": "Neon Rain",
        "audioUrl": "https://cdn.example/neon.mp3",
        "imageUrl": "https://cdn.example/neon.jpg",
        "durationSeconds": 187, "tags": "synthwave, rain",
        "lyrics": "neon rain on the window"}
    assert out["songs"][1]["id"] == "clip-2"


def test_task_succeeded_data_object_camelcase_variants():
    # data as a single object, camelCase fields, "m:ss" duration,
    # tags as a list, no explicit status (audio present -> succeeded).
    client = make_client(FakeFetch((200, {"data": {
        "id": "clip-9", "title": "Camel",
        "audioUrl": "https://cdn.example/c.mp3",
        "imageUrl": "https://cdn.example/c.jpg",
        "duration": "3:07", "tags": ["pop", "bright"],
        "lyrics": "la la"}})))
    out = client.task("task-9")
    assert out["status"] == "succeeded"
    assert out["songs"] == [{
        "id": "clip-9", "title": "Camel",
        "audioUrl": "https://cdn.example/c.mp3",
        "imageUrl": "https://cdn.example/c.jpg",
        "durationSeconds": 187, "tags": "pop, bright",
        "lyrics": "la la"}]


def test_task_failed_carries_error():
    client = make_client(FakeFetch(
        (200, {"status": "failed", "error": "generation failed: policy"})))
    out = client.task("task-1")
    assert out == {"taskId": "task-1", "status": "failed", "songs": [],
                   "error": "generation failed: policy"}


@pytest.mark.parametrize("status", [401, 402, 429, 500])
def test_upstream_error_status_and_no_key_leak(status):
    # Even an upstream body echoing the key must not leak it.
    client = make_client(FakeFetch(
        (status, {"message": "bad key test-key, slow down"})))
    with pytest.raises(MusicAPIError) as excinfo:
        client.create("x")
    assert excinfo.value.status == status
    assert "test-key" not in str(excinfo.value)
    assert "[redacted]" in str(excinfo.value)


# ------------------------------ endpoints -------------------------------- #
def test_endpoints_not_configured_503_and_zero_calls(tmp_path):
    fetch = FakeFetch()
    http = make_http(tmp_path, MusicAPIClient(fetch=fetch))

    r = http.get("/api/generate/status")
    assert r.status_code == 200
    body = r.json()
    assert body["source"] == "musicapi"
    assert body["configured"] is False and body["available"] is False
    assert "MUSICAPI_KEY" in body["reason"]

    r = http.post("/api/generate", json={"prompt": "a song"})
    assert r.status_code == 503 and "MUSICAPI_KEY" in r.json()["detail"]
    r = http.get("/api/generate/task-1")
    assert r.status_code == 503 and "MUSICAPI_KEY" in r.json()["detail"]

    assert http.get("/api/health").json()["musicapiConfigured"] is False
    assert fetch.calls == []  # nothing was ever called upstream


def test_endpoints_create_poll_and_health(tmp_path):
    fetch = FakeFetch(
        (200, {"task_id": "task-1"}),
        (202, None),
        (200, {"task_id": "task-1", "status": "succeeded",
               "data": [SONG]}))
    http = make_http(tmp_path, make_client(fetch))

    r = http.get("/api/generate/status")
    assert r.json() == {"source": "musicapi", "configured": True,
                        "available": True, "reason": None}
    assert http.get("/api/health").json()["musicapiConfigured"] is True

    r = http.post("/api/generate", json={"prompt": "lofi rain song"})
    assert r.status_code == 200
    assert r.json() == {"taskId": "task-1", "status": "pending"}
    assert fetch.calls[0][3] == {
        "custom_mode": False, "mv": "sonic-v5",
        "gpt_description_prompt": "lofi rain song"}

    r = http.get("/api/generate/task-1")
    assert r.json() == {"taskId": "task-1", "status": "pending",
                        "songs": [], "error": None}

    r = http.get("/api/generate/task-1")
    body = r.json()
    assert body["status"] == "succeeded" and body["error"] is None
    assert body["songs"][0]["audioUrl"] == "https://cdn.example/neon.mp3"
    assert body["songs"][0]["durationSeconds"] == 187
    assert "test-key" not in r.text


def test_endpoint_custom_mode_via_title_and_tags(tmp_path):
    fetch = FakeFetch((200, {"task_id": "task-3"}))
    http = make_http(tmp_path, make_client(fetch))
    r = http.post("/api/generate", json={
        "prompt": "my own lyrics", "title": "Mine", "tags": "indie"})
    assert r.status_code == 200 and r.json()["taskId"] == "task-3"
    assert fetch.calls[0][3] == {
        "custom_mode": True, "mv": "sonic-v5", "prompt": "my own lyrics",
        "title": "Mine", "tags": "indie"}

    fetch2 = FakeFetch((200, {"task_id": "task-4"}))
    http2 = make_http(tmp_path, make_client(fetch2))
    r = http2.post("/api/generate", json={
        "prompt": "lyrics only", "customMode": True})
    assert r.status_code == 200
    assert fetch2.calls[0][3]["custom_mode"] is True
    assert fetch2.calls[0][3]["prompt"] == "lyrics only"


@pytest.mark.parametrize("upstream,expected",
                         [(401, 401), (402, 402), (429, 429), (500, 502),
                          (404, 502)])
def test_endpoint_upstream_error_mapping(tmp_path, upstream, expected):
    fetch = FakeFetch((upstream, {"message": "upstream says no test-key"}))
    http = make_http(tmp_path, make_client(fetch))
    r = http.post("/api/generate", json={"prompt": "a song"})
    assert r.status_code == expected
    assert "test-key" not in r.text


def test_endpoint_validation_422(tmp_path):
    fetch = FakeFetch()
    http = make_http(tmp_path, make_client(fetch))
    assert http.post("/api/generate",
                     json={"prompt": "x", "mv": "nope"}).status_code == 422
    assert http.post("/api/generate", json={
        "prompt": "x" * (MAX_PROMPT_LENGTH + 1)}).status_code == 422
    assert http.post("/api/generate",
                     json={"prompt": "   "}).status_code == 422
    assert http.post("/api/generate", json={}).status_code == 422
    assert fetch.calls == []
