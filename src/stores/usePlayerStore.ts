import { create } from 'zustand';
import { getSecureItem, setSecureItem } from '@/services/storage';
import { useLibraryStore } from '@/stores/useLibraryStore';
import type { RepeatMode, Track } from '@/types/music';

interface PlayerState {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  positionMs: number;
  shuffle: boolean;
  repeatMode: RepeatMode;
  playerExpanded: boolean;
  playbackError: string | null;
  playbackNonce: number;
  seekNonce: number;
  seekTargetMs: number;
  /** preview = 30s iTunes preview, youtube = visible embed, generated = full AI audio_url. */
  playbackMode: 'preview' | 'youtube' | 'generated' | 'free';
  previewStatus: 'idle' | 'loading' | 'ready' | 'unavailable';
  previewArtworkUrl: string | null;
  previewDurationMs: number;
  volume: number;
  setVolume: (volume: number) => void;
  /** Epoch ms when the sleep timer pauses playback, or null when off. */
  sleepTimerEndsAt: number | null;
  sleepTimerMinutes: number | null;
  setSleepTimer: (minutes: number | null) => void;
  /** Audio-mode state for Profile diagnostics (set by PreviewAudioPlayer). */
  audioModeInfo: string;
  setAudioModeInfo: (info: string) => void;
  setPlaybackMode: (mode: 'preview' | 'youtube' | 'generated' | 'free', options?: { resetPosition?: boolean }) => void;
  setPreviewState: (status: PlayerState['previewStatus'], artworkUrl: string | null) => void;
  playTrack: (track: Track, contextQueue?: Track[]) => void;
  togglePlayPause: () => void;
  skipNext: () => void;
  skipPrevious: () => void;
  seekTo: (positionMs: number) => void;
  tick: (deltaMs: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  addToQueue: (track: Track) => void;
  clearPlayer: () => void;
  setPlayerExpanded: (expanded: boolean) => void;
  setPlaybackError: (message: string | null, options?: { keepPlaying?: boolean }) => void;
  setPlayingFromEmbed: (playing: boolean) => void;
  setPositionFromEmbed: (positionMs: number, durationMs?: number) => void;
  handleEmbedEnded: () => void;
}

const REPEAT_CYCLE: RepeatMode[] = ['off', 'all', 'one'];
const VOLUME_KEY = 'tunely.volume';
let volumeSaveTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTimer: ReturnType<typeof setTimeout> | null = null;
/** Honest estimate: catalogue previews count 30s, full audio counts its length. */
function estimatedPlayMs(track: Track): number {
  return track.source === 'generated' || track.source === 'free'
    ? track.durationMs
    : 30_000;
}
function persistVolume(volume: number) {
  if (volumeSaveTimer) clearTimeout(volumeSaveTimer);
  volumeSaveTimer = setTimeout(() => {
    void setSecureItem(VOLUME_KEY, String(volume)).catch(() => {});
  }, 250);
}
export const NO_AUDIO =
  'This track has no playable source. Search YouTube Music for a real track.';

/** YouTube tracks play via preview/embed; generated/free via audioUrl. */
export function isPlayableTrack(track: Track | null | undefined): boolean {
  if (!track) return false;
  if (track.source === 'youtube') return true;
  return (track.source === 'generated' || track.source === 'free')
    && Boolean(track.audioUrl);
}

function trackPatch(track: Track) {
  const playable = isPlayableTrack(track);
  const generated = track.source === 'generated';
  const free = track.source === 'free';
  return {
    currentTrack: track,
    positionMs: 0,
    isPlaying: playable,
    playbackError: playable ? null : NO_AUDIO,
    // No YouTube video screen by default: square artwork + 30s preview.
    // 'youtube' (visible embed) only when user taps 'Full song'.
    // Generated songs play their full audio_url headlessly instead.
    playbackMode: generated ? ('generated' as const)
      : free ? ('free' as const) : ('preview' as const),
    previewStatus: (generated || free) && playable ? ('ready' as const) : ('idle' as const),
    previewArtworkUrl: null,
    previewDurationMs: generated || free ? track.durationMs : 30000,
  };
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentTrack: null,
  queue: [],
  queueIndex: 0,
  isPlaying: false,
  positionMs: 0,
  shuffle: false,
  repeatMode: 'off',
  playerExpanded: false,
  playbackError: null,
  playbackNonce: 0,
  seekNonce: 0,
  seekTargetMs: 0,
  playbackMode: 'preview',
  previewStatus: 'idle',
  previewArtworkUrl: null,
  previewDurationMs: 30000,
  volume: 0.8,
  sleepTimerEndsAt: null,
  sleepTimerMinutes: null,
  setSleepTimer: (minutes) => {
    if (sleepTimer) clearTimeout(sleepTimer);
    sleepTimer = null;
    if (!minutes || minutes <= 0) {
      set({ sleepTimerEndsAt: null, sleepTimerMinutes: null });
      return;
    }
    sleepTimer = setTimeout(() => {
      sleepTimer = null;
      set({ sleepTimerEndsAt: null, sleepTimerMinutes: null, isPlaying: false });
    }, minutes * 60_000);
    set({ sleepTimerEndsAt: Date.now() + minutes * 60_000, sleepTimerMinutes: minutes });
  },
  audioModeInfo: 'Not configured yet',
  setAudioModeInfo: (audioModeInfo) => set({ audioModeInfo }),
  setVolume: (volume) => {
    const clamped = Math.min(1, Math.max(0, volume));
    set({ volume: clamped });
    persistVolume(clamped);
  },

  playTrack: (track, contextQueue) => {
    // Never start silent because the volume slider was left at zero
    // (incl. a persisted 0 from an earlier session).
    if (get().volume < 0.05) get().setVolume(0.8);
    const baseQueue = contextQueue && contextQueue.length > 0 ? contextQueue : get().queue;
    const existingIndex = baseQueue.findIndex((item) => item.id === track.id);
    const nextQueue = existingIndex >= 0 ? baseQueue : [track, ...baseQueue];
    useLibraryStore.getState().recordPlayed(track.id, estimatedPlayMs(track));
    // Cache so Recently Played can resolve real history later.
    useLibraryStore.getState().cacheRemoteTracks(nextQueue);
    set((state) => ({
      ...trackPatch(track),
      queue: nextQueue,
      queueIndex: existingIndex >= 0 ? existingIndex : 0,
      playbackNonce: state.playbackNonce + 1,
    }));
  },

  togglePlayPause: () => {
    const { currentTrack, isPlaying } = get();
    if (!currentTrack) return;
    if (!isPlayableTrack(currentTrack)) {
      set({ isPlaying: false, playbackError: NO_AUDIO });
      return;
    }
    if (!isPlaying && get().volume < 0.05) get().setVolume(0.8);
    set({ isPlaying: !isPlaying, playbackError: null });
  },

  skipNext: () => {
    const { queue, queueIndex, shuffle, repeatMode, currentTrack } = get();
    if (queue.length === 0) return;
    if (repeatMode === 'one' && currentTrack) {
      set((state) => ({
        ...trackPatch(currentTrack),
        playbackNonce: state.playbackNonce + 1,
      }));
      return;
    }
    let nextIndex: number;
    if (shuffle && queue.length > 1) {
      nextIndex = queueIndex;
      while (nextIndex === queueIndex) {
        nextIndex = Math.floor(Math.random() * queue.length);
      }
    } else if (queueIndex + 1 < queue.length) {
      nextIndex = queueIndex + 1;
    } else if (repeatMode === 'all') {
      nextIndex = 0;
    } else {
      set({ isPlaying: false, positionMs: 0 });
      return;
    }
    const nextTrack = queue[nextIndex];
    useLibraryStore.getState().recordPlayed(nextTrack.id, estimatedPlayMs(nextTrack));
    set((state) => ({
      ...trackPatch(nextTrack),
      queueIndex: nextIndex,
      playbackNonce: state.playbackNonce + 1,
    }));
  },

  skipPrevious: () => {
    const { queue, queueIndex, positionMs, currentTrack } = get();
    if (!currentTrack) return;
    if (positionMs > 3_000 || queue.length === 0) {
      get().seekTo(0);
      return;
    }
    const prevIndex = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    const prevTrack = queue[prevIndex];
    useLibraryStore.getState().recordPlayed(prevTrack.id, estimatedPlayMs(prevTrack));
    set((state) => ({
      ...trackPatch(prevTrack),
      queueIndex: prevIndex,
      playbackNonce: state.playbackNonce + 1,
    }));
  },

  seekTo: (positionMs) => {
    const { currentTrack } = get();
    if (!currentTrack) return;
    const clamped = Math.max(
      0,
      currentTrack.durationMs > 0
        ? Math.min(currentTrack.durationMs, positionMs)
        : positionMs,
    );
    set((state) => ({
      positionMs: clamped,
      seekTargetMs: clamped,
      seekNonce: state.seekNonce + 1,
    }));
  },

  tick: () => {},

  toggleShuffle: () => set((state) => ({ shuffle: !state.shuffle })),

  cycleRepeat: () =>
    set((state) => ({
      repeatMode:
        REPEAT_CYCLE[(REPEAT_CYCLE.indexOf(state.repeatMode) + 1) % REPEAT_CYCLE.length],
    })),

  addToQueue: (track) =>
    set((state) =>
      state.queue.some((item) => item.id === track.id)
        ? state
        : { queue: [...state.queue, track] },
    ),

  clearPlayer: () =>
    set({
      currentTrack: null,
      queue: [],
      queueIndex: 0,
      isPlaying: false,
      positionMs: 0,
      playbackError: null,
      playbackMode: 'preview',
      previewStatus: 'idle',
      previewArtworkUrl: null,
    }),

  setPlayerExpanded: (expanded) => set({ playerExpanded: expanded }),
  setPlaybackError: (message, options) =>
    set(message
      ? { playbackError: message, ...(options?.keepPlaying ? {} : { isPlaying: false }) }
      : { playbackError: null }),
  setPlayingFromEmbed: (playing) => set({ isPlaying: playing }),
  setPlaybackMode: (mode, options) => {
    // Generated songs only have the one (full-audio) mode; never let a
    // stray preview/youtube switch strand them without a player.
    const source = get().currentTrack?.source;
    if (source === 'generated' && mode !== 'generated') return;
    if (source === 'free' && mode !== 'free') return;
    set({
      playbackMode: mode,
      ...(options?.resetPosition === false ? {} : { positionMs: 0 }),
      playbackError: null,
      isPlaying: true,
    });
  },
  setPreviewState: (previewStatus, previewArtworkUrl) =>
    set({ previewStatus, previewArtworkUrl }),
  setPositionFromEmbed: (positionMs, durationMs) => {
    const { currentTrack, playbackMode } = get();
    if (!currentTrack || !isPlayableTrack(currentTrack)) return;
    if (playbackMode === 'preview') {
      set({
        positionMs,
        previewDurationMs:
          durationMs && durationMs > 0 ? durationMs : get().previewDurationMs,
      });
      return;
    }
    set({
      positionMs,
      currentTrack:
        durationMs && durationMs > 0 && Math.abs(durationMs - currentTrack.durationMs) > 1500
          ? { ...currentTrack, durationMs }
          : currentTrack,
    });
  },
  handleEmbedEnded: () => get().skipNext(),
}));

// Restore persisted volume on launch (no setup needed).
void getSecureItem(VOLUME_KEY)
  .then((saved) => {
    const parsed = saved == null ? NaN : Number(saved);
    if (Number.isFinite(parsed)) {
      // A persisted 0 is treated as "muted by accident": restore to
      // the audible default instead of launching silent.
      const restored = Math.min(1, Math.max(0, parsed));
      usePlayerStore.setState({ volume: restored < 0.05 ? 0.8 : restored });
    }
  })
  .catch(() => {});
