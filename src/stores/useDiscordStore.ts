import { create } from 'zustand';
import {
  tunelyApi,
  type DiscordPresencePayload,
  type DiscordUser,
} from '@/services/api';
import { getSecureItem, setSecureItem } from '@/services/storage';
import { usePlayerStore } from '@/stores/usePlayerStore';
import type { Track } from '@/types/music';

const PRESENCE_ENABLED_KEY = 'tunely.discord.presenceEnabled';
const PRESENCE_DEBOUNCE_MS = 700;

export type DiscordLinkState = 'unknown' | 'ready' | 'unreachable';

interface DiscordState {
  linkState: DiscordLinkState;
  linked: boolean;
  /** false when the backend has no Discord app configured; null if unknown. */
  configured: boolean | null;
  user: DiscordUser | null;
  presenceEnabled: boolean;
  refreshing: boolean;
  error: string | null;
  hydrate: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  setPresenceEnabled: (enabled: boolean) => Promise<void>;
  unlink: () => Promise<void>;
}

let presenceTimer: ReturnType<typeof setTimeout> | null = null;
let lastSentTrack: Track | null = null;
let hydratePromise: Promise<void> | null = null;
let refreshQueued = false;
let presenceToggleTouched = false;

function presencePayload(
  track: Track,
  isPlaying: boolean,
  positionMs: number,
  durationMs: number = track.durationMs,
): DiscordPresencePayload {
  return {
    trackId: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album || null,
    thumbnailUrl: track.thumbnailUrl ?? null,
    isPlaying,
    positionMs: Math.max(0, Math.round(positionMs)),
    durationMs: Math.max(0, Math.round(durationMs)),
  };
}

function sendPresenceNow(): void {
  const { linked, presenceEnabled } = useDiscordStore.getState();
  if (!linked || !presenceEnabled) return;
  const { currentTrack, isPlaying, positionMs, playbackMode, previewDurationMs } =
    usePlayerStore.getState();
  if (!currentTrack) {
    // Player cleared (e.g. sign-out): report the last track as paused
    // so a stale "now playing" does not linger.
    if (lastSentTrack) {
      const track = lastSentTrack;
      lastSentTrack = null;
      tunelyApi.discordPresence(presencePayload(track, false, 0)).catch(() => {});
    }
    return;
  }
  lastSentTrack = currentTrack;
  // In preview mode only the 30s preview plays, so presence should
  // end with it; switching to Full song re-sends with full duration.
  const durationMs = playbackMode === 'preview' && previewDurationMs > 0
    ? previewDurationMs
    : currentTrack.durationMs;
  tunelyApi
    .discordPresence(presencePayload(currentTrack, isPlaying, positionMs, durationMs))
    .catch(() => {});
}

/** Debounced, fire-and-forget now-playing sync. */
function schedulePresence(): void {
  if (presenceTimer) clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    sendPresenceNow();
  }, PRESENCE_DEBOUNCE_MS);
}

function cancelScheduledPresence(): void {
  if (presenceTimer) clearTimeout(presenceTimer);
  presenceTimer = null;
}

export const useDiscordStore = create<DiscordState>((set, get) => ({
  linkState: 'unknown',
  linked: false,
  configured: null,
  user: null,
  // Linking Discord is the opt-in; the toggle can turn presence off
  // and that choice is persisted on-device.
  presenceEnabled: true,
  refreshing: false,
  error: null,

  hydrate: () => {
    if (!hydratePromise) {
      hydratePromise = (async () => {
        try {
          const saved = await getSecureItem(PRESENCE_ENABLED_KEY);
          if (saved != null && !presenceToggleTouched) {
            set({ presenceEnabled: saved === 'true' });
          }
        } catch {
          // Keep the default if persistence is unavailable.
        }
        await get().refreshStatus();
      })();
    }
    return hydratePromise;
  },

  refreshStatus: async () => {
    if (get().refreshing) {
      // e.g. returning from Discord sign-in while an earlier check is
      // still in flight: run one more check after it settles.
      refreshQueued = true;
      return;
    }
    set({ refreshing: true });
    try {
      const status = await tunelyApi.discordStatus();
      const wasLinked = get().linked;
      set({
        linkState: 'ready',
        linked: status.linked,
        configured: status.configured,
        user: status.user,
        error: null,
        refreshing: false,
      });
      // Newly linked (or first check) while a track is playing:
      // publish the current now-playing state right away.
      if (status.linked && !wasLinked) schedulePresence();
    } catch (err) {
      set({
        linkState: 'unreachable',
        error: err instanceof Error ? err.message : 'Could not check Discord status.',
        refreshing: false,
      });
    }
    if (refreshQueued) {
      refreshQueued = false;
      await get().refreshStatus();
    }
  },

  setPresenceEnabled: async (enabled) => {
    presenceToggleTouched = true;
    const { linked, presenceEnabled: wasEnabled } = get();
    set({ presenceEnabled: enabled });
    try {
      await setSecureItem(PRESENCE_ENABLED_KEY, String(enabled));
    } catch {
      // Keep the in-memory value even if persistence fails.
    }
    if (enabled) {
      schedulePresence();
    } else if (linked && wasEnabled) {
      // One final paused update so presence does not stick on the
      // last track after the user turns it off.
      cancelScheduledPresence();
      const { currentTrack, positionMs } = usePlayerStore.getState();
      const track = currentTrack ?? lastSentTrack;
      lastSentTrack = null;
      if (track) {
        tunelyApi
          .discordPresence(presencePayload(track, false, positionMs))
          .catch(() => {});
      }
    }
  },

  unlink: async () => {
    cancelScheduledPresence();
    await tunelyApi.discordUnlink();
    lastSentTrack = null;
    set({ linkState: 'ready', linked: false, user: null, error: null });
  },
}));

// Send now-playing on track / play / pause changes (debounced inside).
// Position ticks are ignored: the payload reads the live position when
// the debounced send fires.
usePlayerStore.subscribe((state, prevState) => {
  if (
    state.currentTrack?.id !== prevState.currentTrack?.id
    || state.isPlaying !== prevState.isPlaying
    || state.playbackMode !== prevState.playbackMode
  ) {
    schedulePresence();
  }
});
