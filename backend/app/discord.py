"""Discord OAuth2 (identify) + Rich Presence payload builder.

Config comes only from env: DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET,
DISCORD_REDIRECT_URI (must match the redirect registered in the
Discord developer portal). No secrets in code; tokens are stored
server-side in the existing session store and never sent to clients.

Note on presence: Discord does not let a server set a user's presence
from an OAuth ``identify`` token (that needs the user's gateway
connection / a local RPC client). So ``build_presence`` produces the
activity payload for the client to apply, and the backend stores the
latest now-playing per session.
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

DISCORD_API = "https://discord.com/api"
AUTHORIZE_URL = "https://discord.com/oauth2/authorize"
_USER_AGENT = "Tunely backend (Discord OAuth)"

# Activity type 2 = Listening.
ACTIVITY_LISTENING = 2


class DiscordError(RuntimeError):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def discord_config() -> dict:
    return {
        "client_id": os.getenv("DISCORD_CLIENT_ID", "").strip(),
        "client_secret": os.getenv("DISCORD_CLIENT_SECRET", "").strip(),
        "redirect_uri": os.getenv("DISCORD_REDIRECT_URI", "").strip(),
    }


def discord_configured(config: Optional[dict] = None) -> bool:
    config = config or discord_config()
    return all(config.values())


def avatar_url(user: dict) -> Optional[str]:
    if user.get("avatar") and user.get("id"):
        return f"https://cdn.discordapp.com/avatars/{user['id']}/{user['avatar']}.png"
    return None


def public_user(user: Optional[dict]) -> Optional[dict]:
    if not user:
        return None
    return {"id": user.get("id"), "username": user.get("username"),
            "globalName": user.get("global_name") or user.get("globalName"),
            "avatarUrl": user.get("avatarUrl") or avatar_url(user)}


class DiscordClient:
    """``transport(method, url, headers, body_bytes) -> (status, json)``
    is injectable for tests; default is urllib."""

    def __init__(self, config: Optional[dict] = None, *,
                 transport: Optional[Callable[..., tuple[int, Any]]] = None,
                 timeout: float = 8.0):
        self.config = config or discord_config()
        self.timeout = timeout
        self._transport = transport or self._urllib_transport

    @property
    def configured(self) -> bool:
        return discord_configured(self.config)

    def _urllib_transport(self, method: str, url: str, headers: dict,
                          body: Optional[bytes]) -> tuple[int, Any]:
        request = urllib.request.Request(url, data=body, method=method,
                                         headers={**headers,
                                                  "User-Agent": _USER_AGENT})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read().decode("utf-8"))
            except Exception:
                return e.code, None

    def _call(self, method: str, url: str, headers: dict,
              body: Optional[bytes] = None) -> dict:
        try:
            status, data = self._transport(method, url, headers, body)
        except DiscordError:
            raise
        except Exception as e:
            raise DiscordError(f"Discord request failed: {e}") from e
        if status >= 400 or not isinstance(data, dict):
            detail = ""
            if isinstance(data, dict):
                detail = data.get("error_description") or data.get("message") \
                    or data.get("error") or ""
            raise DiscordError(
                f"Discord request failed (HTTP {status})"
                + (f": {detail}" if detail else ""),
                status=400 if status in (400, 401) else 502)
        return data

    def auth_url(self, state: str) -> str:
        params = {
            "client_id": self.config["client_id"],
            "redirect_uri": self.config["redirect_uri"],
            "response_type": "code",
            "scope": "identify",
            "state": state,
        }
        return f"{AUTHORIZE_URL}?{urllib.parse.urlencode(params)}"

    def exchange_code(self, code: str) -> dict:
        body = urllib.parse.urlencode({
            "client_id": self.config["client_id"],
            "client_secret": self.config["client_secret"],
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": self.config["redirect_uri"],
        }).encode()
        token = self._call(
            "POST", f"{DISCORD_API}/oauth2/token",
            {"Content-Type": "application/x-www-form-urlencoded"}, body)
        if not token.get("access_token"):
            raise DiscordError("Discord token exchange returned no access token",
                               status=502)
        return {
            "access_token": token["access_token"],
            "refresh_token": token.get("refresh_token"),
            "token_type": token.get("token_type", "Bearer"),
            "scope": token.get("scope", "identify"),
            "expires_at": int(time.time()) + int(token.get("expires_in", 604800)),
        }

    def fetch_user(self, access_token: str) -> dict:
        user = self._call("GET", f"{DISCORD_API}/users/@me",
                          {"Authorization": f"Bearer {access_token}"})
        return {**public_user(user), "avatar": user.get("avatar")}


def default_discord_client() -> DiscordClient:
    return DiscordClient()


def build_presence(now_playing: dict, *, now_ms: Optional[int] = None) -> Optional[dict]:
    """Now-playing dict -> Discord activity payload, or None when stopped.

    Accepts the app's field spellings: title|song, artist, album,
    artworkUrl|thumbnailUrl|largeImage|albumArt, durationSeconds|
    durationMs, positionSeconds|positionMs, startedAtMs, isPlaying.
    """
    if now_playing.get("isPlaying") is False or now_playing.get("playing") is False:
        return None
    title = (now_playing.get("title") or now_playing.get("song") or "").strip()
    if not title:
        return None
    artist = (now_playing.get("artist") or "").strip()
    album = (now_playing.get("album") or "").strip() \
        if isinstance(now_playing.get("album"), str) else \
        ((now_playing.get("album") or {}).get("title") or "")
    artwork = (now_playing.get("artworkUrl") or now_playing.get("thumbnailUrl")
               or now_playing.get("largeImage") or now_playing.get("albumArt")
               or now_playing.get("large_image"))
    duration_ms = now_playing.get("durationMs")
    if not duration_ms and now_playing.get("durationSeconds"):
        duration_ms = int(now_playing["durationSeconds"]) * 1000
    position_ms = now_playing.get("positionMs")
    if position_ms is None and now_playing.get("positionSeconds") is not None:
        position_ms = int(now_playing["positionSeconds"]) * 1000
    now_ms = int(now_ms if now_ms is not None else time.time() * 1000)
    start_ms = now_playing.get("startedAtMs") or now_playing.get("startMs")
    if not start_ms:
        start_ms = now_ms - int(position_ms or 0)
    timestamps: dict[str, int] = {"start": int(start_ms)}
    if duration_ms:
        timestamps["end"] = int(start_ms) + int(duration_ms)
    presence: dict[str, Any] = {
        "name": "Tunely",
        "type": ACTIVITY_LISTENING,
        "details": title,
        "state": artist or "Tunely",
        "timestamps": timestamps,
    }
    if artwork:
        presence["assets"] = {"large_image": artwork,
                              "large_text": album or title}
    return presence
