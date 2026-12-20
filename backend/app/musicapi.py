"""MusicAPI.ai (Sonic) AI song generation client -- optional feature.

Talks to ``https://api.musicapi.ai`` with the key taken from the
environment -- ``MUSICAPI_KEY`` only, never hard-coded:

    POST /api/v1/sonic/create        {custom_mode, mv, ...} -> {task_id}
    GET  /api/v1/sonic/task/{id}     202 / {type: "not_ready"} = pending,
                                     terminal {data: [{title, audio_url,
                                     ...}]}, status pending / running /
                                     succeeded / failed

Two create modes (see :meth:`MusicAPIClient.create`):

- description mode: ``{custom_mode: false, mv, gpt_description_prompt}``
  -- the prompt describes the song and MusicAPI writes the lyrics.
- custom mode: ``{custom_mode: true, mv, prompt (lyrics), title, tags}``
  -- chosen when ``custom_mode`` is true OR both ``title`` and ``tags``
  are given.

Without ``MUSICAPI_KEY`` nothing is ever called: :meth:`status`
reports ``configured: False`` and ``create`` / ``task`` raise
:class:`MusicAPINotConfigured` before any network access. The key is
only ever sent as the ``Authorization: Bearer`` header and is redacted
from any upstream error text.

Parsing is defensive: ``data`` may be an array or a single object,
song fields may be snake_case or camelCase (``audio_url`` /
``audioUrl``, ``image_url``, ``duration`` / ``duration_seconds`` ...),
and task status synonyms (queued / processing / completed / ...) are
normalized to ``pending | running | succeeded | failed``.

``fetch`` is injectable for tests:
``fetch(method, url, headers, body) -> (status, parsed_json)`` where
``body`` is the JSON dict to send (``None`` for GET). The default
implementation is urllib-only with a timeout.
"""
from __future__ import annotations

import json
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

BASE_URL = "https://api.musicapi.ai"
SOURCE = "musicapi"
DEFAULT_TIMEOUT_SECONDS = 30.0

# Model versions accepted by the Sonic create endpoint.
ALLOWED_MV = ("sonic-v3-5", "sonic-v4", "sonic-v4-5", "sonic-v4-5-plus",
              "sonic-v5")
DEFAULT_MV = "sonic-v5"

# Input caps (validated client-side, before any network call).
MAX_PROMPT_LENGTH = 3000   # description, or lyrics in custom mode
MAX_TITLE_LENGTH = 100
MAX_TAGS_LENGTH = 500
MAX_TASK_ID_LENGTH = 200

TASK_STATUSES = ("pending", "running", "succeeded", "failed")
_STATUS_ALIASES = {
    "pending": "pending", "queued": "pending", "queue": "pending",
    "not_ready": "pending", "not-ready": "pending", "waiting": "pending",
    "created": "pending", "submitted": "pending",
    "running": "running", "processing": "running",
    "in_progress": "running", "in-progress": "running",
    "generating": "running", "started": "running",
    "succeeded": "succeeded", "success": "succeeded",
    "successful": "succeeded", "completed": "succeeded",
    "complete": "succeeded", "done": "succeeded", "finished": "succeeded",
    "ready": "succeeded",
    "failed": "failed", "failure": "failed", "error": "failed",
    "errored": "failed", "cancelled": "failed", "canceled": "failed",
}

__all__ = [
    "ALLOWED_MV", "BASE_URL", "DEFAULT_MV", "MAX_PROMPT_LENGTH",
    "MAX_TAGS_LENGTH", "MAX_TITLE_LENGTH", "SOURCE", "TASK_STATUSES",
    "MusicAPIClient", "MusicAPIError", "MusicAPINotConfigured",
    "MusicApiClient", "MusicApiError", "MusicApiNotConfigured",
    "NotConfigured", "default_musicapi_client", "musicapi_configured",
    "musicapi_status", "normalize_song", "normalize_task_status",
]


class MusicAPIError(RuntimeError):
    """MusicAPI.ai unreachable / error payload / unusable response."""

    def __init__(self, message: str, *, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


class MusicAPINotConfigured(MusicAPIError):
    """No MUSICAPI_KEY in the environment; nothing was called."""


# Aliases (naming variants callers/tests may reasonably use).
MusicApiError = MusicAPIError
MusicApiNotConfigured = MusicAPINotConfigured
NotConfigured = MusicAPINotConfigured


def _env_api_key() -> Optional[str]:
    value = (os.getenv("MUSICAPI_KEY") or "").strip()
    return value or None


def musicapi_configured() -> bool:
    """True when MUSICAPI_KEY is present in the environment."""
    return _env_api_key() is not None


def musicapi_status() -> dict:
    """Status dict for a fresh env-configured client (no network)."""
    return MusicAPIClient().status()


# --------------------------------------------------------------------------- #
# Defensive parsing helpers
# --------------------------------------------------------------------------- #
def normalize_task_status(value: Any) -> Optional[str]:
    """Map an upstream status value to pending/running/succeeded/failed,
    or None when it is missing/unrecognized."""
    if not isinstance(value, str):
        return None
    return _STATUS_ALIASES.get(value.strip().lower())


def _first(item: dict, *keys: str) -> Any:
    for key in keys:
        value = item.get(key)
        if value is not None and value != "":
            return value
    return None


def _text_or_none(value: Any) -> Optional[str]:
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _duration_seconds(value: Any) -> Optional[float]:
    """Seconds from a number, numeric string, or "m:ss" / "h:mm:ss"."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if ":" in text:
            try:
                parts = [float(p) for p in text.split(":")]
            except ValueError:
                return None
            seconds = 0.0
            for part in parts:
                seconds = seconds * 60 + part
            return seconds
        try:
            return float(text)
        except ValueError:
            return None
    return None


def _tags_text(value: Any) -> Optional[str]:
    if isinstance(value, (list, tuple)):
        joined = ", ".join(str(v).strip() for v in value if str(v).strip())
        return joined or None
    return _text_or_none(value)


def normalize_song(raw: Any) -> dict:
    """One upstream song/clip object -> the backend's normalized shape."""
    item = raw if isinstance(raw, dict) else {}
    # Some payloads wrap the clip as {"data": {...}}.
    if isinstance(item.get("data"), dict) and not _first(
            item, "audio_url", "audioUrl", "title"):
        item = {**item["data"],
                **{k: v for k, v in item.items() if k != "data"}}
    duration = _duration_seconds(_first(
        item, "duration", "duration_seconds", "durationSeconds",
        "duration_sec"))
    if duration is None:
        duration_ms = _duration_seconds(_first(
            item, "duration_ms", "durationMs"))
        duration = duration_ms / 1000 if duration_ms is not None else None
    if duration is not None and float(duration).is_integer():
        duration = int(duration)
    return {
        "id": _text_or_none(_first(item, "id", "clip_id", "clipId",
                                   "song_id", "songId")),
        "title": _text_or_none(_first(item, "title", "name")),
        "audioUrl": _text_or_none(_first(
            item, "audio_url", "audioUrl", "audio", "stream_audio_url",
            "streamAudioUrl", "url")),
        "imageUrl": _text_or_none(_first(
            item, "image_url", "imageUrl", "image", "cover_url",
            "coverUrl", "thumbnail_url", "thumbnailUrl", "thumbnail")),
        "durationSeconds": duration,
        "tags": _tags_text(_first(item, "tags", "style", "genre")),
        "lyrics": _text_or_none(_first(item, "lyrics", "lyric", "prompt")),
    }


def _songs_from(data: Any) -> list[dict]:
    """data array | data object | {songs: [...]} | bare song -> songs[]."""
    if isinstance(data, list):
        return [normalize_song(item) for item in data
                if isinstance(item, dict)]
    if isinstance(data, dict):
        for key in ("songs", "clips", "results", "items"):
            if isinstance(data.get(key), list):
                return _songs_from(data[key])
        if _first(data, "audio_url", "audioUrl", "title", "id"):
            return [normalize_song(data)]
    return []


def _error_detail(data: Any) -> Optional[str]:
    if isinstance(data, dict):
        for key in ("error", "message", "detail", "fail_reason",
                    "failure_reason", "reason"):
            value = data.get(key)
            if isinstance(value, dict):
                nested = _error_detail(value)
                if nested:
                    return nested
            elif isinstance(value, str) and value.strip():
                return value.strip()
    elif isinstance(data, str) and data.strip():
        return data.strip()
    return None


def _clean_text(value: Any, field: str, max_length: int, *,
                required: bool = False) -> Optional[str]:
    if value is None:
        if required:
            raise ValueError(f"{field} is required")
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field} must be a string")
    text = value.strip()
    if not text:
        if required:
            raise ValueError(f"{field} is required")
        return None
    if len(text) > max_length:
        raise ValueError(
            f"{field} must be at most {max_length} characters")
    return text


def _clean_mv(mv: Any) -> str:
    if mv is None or (isinstance(mv, str) and not mv.strip()):
        return DEFAULT_MV
    if not isinstance(mv, str) or mv.strip() not in ALLOWED_MV:
        raise ValueError(
            "mv must be one of: " + ", ".join(ALLOWED_MV))
    return mv.strip()


# --------------------------------------------------------------------------- #
# Client
# --------------------------------------------------------------------------- #
class MusicAPIClient:
    """Sync client; ``fetch`` injectable for tests.

    ``api_key=None`` (default) reads ``MUSICAPI_KEY`` from the
    environment on every call, so a long-lived client picks the key up
    when it is set. Pass an explicit string to pin a key, or ``""`` to
    force unconfigured. The key is never logged or returned.
    """

    def __init__(self, api_key: Optional[str] = None, *,
                 base_url: str = BASE_URL,
                 timeout: float = DEFAULT_TIMEOUT_SECONDS,
                 fetch: Optional[Callable[..., tuple]] = None):
        self._api_key = api_key.strip() if isinstance(api_key, str) else None
        self.base_url = (base_url or BASE_URL).rstrip("/")
        self.timeout = timeout
        self._fetch = fetch or self._urllib_fetch

    # ------------------------------ config ------------------------------- #
    def _key(self) -> Optional[str]:
        if self._api_key is not None:
            return self._api_key or None
        return _env_api_key()

    @property
    def configured(self) -> bool:
        return self._key() is not None

    def status(self) -> dict:
        """Clear configured/not-configured status; never calls upstream."""
        configured = self.configured
        return {
            "source": SOURCE,
            "configured": configured,
            "available": configured,
            "reason": None if configured else (
                "MusicAPI.ai is not configured: set MUSICAPI_KEY in "
                "the backend environment (backend/.env or Vercel env)."),
        }

    def _require_key(self) -> str:
        key = self._key()
        if not key:
            raise MusicAPINotConfigured(self.status()["reason"])
        return key

    def _redact(self, text: Any) -> str:
        out = str(text)
        key = self._key()
        if key:
            out = out.replace(key, "[redacted]")
        return out[:500]

    # ------------------------------ transport ---------------------------- #
    def _urllib_fetch(self, method: str, url: str, headers: dict,
                      body: Optional[dict]) -> tuple:
        data = (json.dumps(body).encode("utf-8")
                if body is not None else None)
        request = urllib.request.Request(url, data=data, headers=headers,
                                         method=method)
        try:
            with urllib.request.urlopen(request,
                                        timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", "replace")
                return resp.status, _parse_json(raw)
        except urllib.error.HTTPError as e:
            try:
                raw = e.read().decode("utf-8", "replace")
            except Exception:
                raw = ""
            return e.code, _parse_json(raw)

    def _request(self, method: str, path: str,
                 body: Optional[dict] = None) -> tuple[int, Any]:
        """One upstream call -> (http_status, parsed_json).

        Raises MusicAPINotConfigured before any network access when no
        key is set, and MusicAPIError for transport failures. HTTP
        error statuses are returned for the caller to map (task
        polling treats 202 as pending, not an error).
        """
        key = self._require_key()
        headers = {"Authorization": f"Bearer {key}",
                   "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        url = self.base_url + path
        try:
            result = self._fetch(method, url, headers, body)
        except MusicAPIError:
            raise
        except Exception as e:  # DNS, timeout, bad JSON, ...
            raise MusicAPIError(self._redact(
                f"MusicAPI.ai request failed ({path}): {e}")) from e
        if isinstance(result, tuple):
            status = result[0] if result else None
            data = result[1] if len(result) > 1 else None
        else:
            status, data = None, None
        if not isinstance(status, int):
            raise MusicAPIError(
                f"MusicAPI.ai {path} returned no HTTP status")
        return status, data

    def _raise_for_status(self, path: str, status: int, data: Any) -> None:
        if status < 400:
            return
        detail = _error_detail(data)
        raise MusicAPIError(self._redact(
            f"MusicAPI.ai {path} returned HTTP {status}"
            + (f": {detail}" if detail else "")), status=status)

    # ------------------------------ create ------------------------------- #
    def create(self, prompt: str, tags: Optional[str] = None,
               title: Optional[str] = None,
               custom_mode: Optional[bool] = None,
               mv: Optional[str] = None) -> dict:
        """Start a generation -> {"taskId": ..., "status": ...}.

        Custom mode (``prompt`` is the lyrics, sent with ``title`` /
        ``tags``) when ``custom_mode`` is true OR both ``title`` and
        ``tags`` are given; otherwise description mode (``prompt`` is
        sent as ``gpt_description_prompt`` and MusicAPI writes lyrics).
        """
        prompt = _clean_text(prompt, "prompt", MAX_PROMPT_LENGTH,
                             required=True)
        title = _clean_text(title, "title", MAX_TITLE_LENGTH)
        tags = _clean_text(tags, "tags", MAX_TAGS_LENGTH)
        model = _clean_mv(mv)
        custom = bool(custom_mode) or bool(title and tags)
        if custom:
            payload: dict[str, Any] = {"custom_mode": True, "mv": model,
                                       "prompt": prompt}
            if title:
                payload["title"] = title
            if tags:
                payload["tags"] = tags
        else:
            payload = {"custom_mode": False, "mv": model,
                       "gpt_description_prompt": prompt}
        status, data = self._request(
            "POST", "/api/v1/sonic/create", payload)
        self._raise_for_status("/api/v1/sonic/create", status, data)
        task_id = None
        if isinstance(data, dict):
            task_id = _text_or_none(_first(
                data, "task_id", "taskId", "id"))
            if task_id is None and isinstance(data.get("data"), dict):
                task_id = _text_or_none(_first(
                    data["data"], "task_id", "taskId", "id"))
        if not task_id:
            detail = _error_detail(data)
            raise MusicAPIError(self._redact(
                "MusicAPI.ai create returned no task_id"
                + (f": {detail}" if detail else "")), status=status)
        upstream_status = normalize_task_status(
            data.get("status") if isinstance(data, dict) else None)
        return {"taskId": task_id, "status": upstream_status or "pending"}

    # ------------------------------- task -------------------------------- #
    def task(self, task_id: str) -> dict:
        """Poll a generation -> normalized
        {taskId, status, songs: [...], error}.

        HTTP 202 or ``{type: "not_ready"}`` is pending; a terminal
        payload carries ``data: [{title, audio_url, ...}]``.
        """
        clean_id = _clean_text(task_id, "taskId", MAX_TASK_ID_LENGTH,
                               required=True)
        path = "/api/v1/sonic/task/" + urllib.parse.quote(
            clean_id, safe="")
        status, data = self._request("GET", path)
        if status == 202:
            return {"taskId": clean_id, "status": "pending",
                    "songs": [], "error": None}
        self._raise_for_status(path, status, data)
        if not isinstance(data, dict):
            raise MusicAPIError(
                "MusicAPI.ai task returned an unusable response",
                status=status)
        if str(data.get("type") or "").strip().lower() == "not_ready":
            return {"taskId": clean_id, "status": "pending",
                    "songs": [], "error": None}

        songs = _songs_from(data.get("data"))
        if not songs:
            songs = _songs_from(data)
        task_status = normalize_task_status(data.get("status"))
        if task_status is None and isinstance(data.get("data"), dict):
            task_status = normalize_task_status(data["data"].get("status"))
        if task_status is None and songs:
            # Songs with playable audio and no status = done; songs
            # without audio yet = still generating.
            task_status = ("succeeded"
                           if any(s["audioUrl"] for s in songs)
                           else "running")
        if task_status is None:
            task_status = "pending"
        error = None
        if task_status == "failed":
            error = self._redact(
                _error_detail(data) or "MusicAPI.ai generation failed")
        return {"taskId": _text_or_none(_first(
                    data, "task_id", "taskId")) or clean_id,
                "status": task_status, "songs": songs, "error": error}


MusicApiClient = MusicAPIClient


def _parse_json(raw: str) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None


_default_client: Optional[MusicAPIClient] = None
_default_lock = threading.Lock()


def default_musicapi_client() -> MusicAPIClient:
    """Process-wide singleton.

    Always returns a client (even unconfigured) so callers can use
    ``.status()`` / ``.configured`` and catch
    :class:`MusicAPINotConfigured` from data methods. The key is read
    from the environment per call.
    """
    global _default_client
    with _default_lock:
        if _default_client is None:
            _default_client = MusicAPIClient()
        return _default_client
