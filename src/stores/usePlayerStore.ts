import { create } from 'zustand';
import { DEMO_TRACKS } from '@/data/catalog';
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
}

const REPEAT_CYCLE: RepeatMode[] = ['off', 'all', 'one'];

export const usePlayerStore = create<PlayerState>((set, get) => ({
  currentTrack: DEMO_TRACKS[0],
  queue: DEMO_TRACKS.slice(0, 6),
  queueIndex: 0,
  isPlaying: false,
  positionMs: 42_000,
  shuffle: false,
  repeatMode: 'off',

  playTrack: (track, contextQueue) => {
    const baseQueue = contextQueue && contextQueue.length > 0 ? contextQueue : get().queue;
    const existingIndex = baseQueue.findIndex((item) => item.id === track.id);
    const nextQueue = existingIndex >= 0 ? baseQueue : [track, ...baseQueue];
    const nextIndex = existingIndex >= 0 ? existingIndex : 0;

    useLibraryStore.getState().recordPlayed(track.id);

    set({
      currentTrack: track,
      queue: nextQueue,
      queueIndex: nextIndex,
      isPlaying: true,
      positionMs: 0,
    });
  },

  togglePlayPause: () => {
    const { currentTrack, isPlaying } = get();
    if (!currentTrack) return;
    set({ isPlaying: !isPlaying });
  },

  skipNext: () => {
    const { queue, queueIndex, shuffle, repeatMode, currentTrack } = get();
    if (queue.length === 0) return;

    if (repeatMode === 'one' && currentTrack) {
      set({ positionMs: 0, isPlaying: true });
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
    useLibraryStore.getState().recordPlayed(nextTrack.id);

    set({
      currentTrack: nextTrack,
      queueIndex: nextIndex,
      positionMs: 0,
      isPlaying: true,
    });
  },

  skipPrevious: () => {
    const { queue, queueIndex, positionMs, currentTrack } = get();
    if (!currentTrack) return;

    if (positionMs > 3_000 || queue.length === 0) {
      set({ positionMs: 0 });
      return;
    }

    const prevIndex = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    const prevTrack = queue[prevIndex];
    useLibraryStore.getState().recordPlayed(prevTrack.id);

    set({
      currentTrack: prevTrack,
      queueIndex: prevIndex,
      positionMs: 0,
      isPlaying: true,
    });
  },

  seekTo: (positionMs) => {
    const { currentTrack } = get();
    if (!currentTrack) return;
    const clamped = Math.max(0, Math.min(currentTrack.durationMs, positionMs));
    set({ positionMs: clamped });
  },

  tick: (deltaMs) => {
    const { isPlaying, currentTrack, positionMs } = get();
    if (!isPlaying || !currentTrack) return;

    const next = positionMs + deltaMs;
    if (next >= currentTrack.durationMs) {
      get().skipNext();
      return;
    }
    set({ positionMs: next });
  },

  toggleShuffle: () => {
    set((state) => ({ shuffle: !state.shuffle }));
  },

  cycleRepeat: () => {
    set((state) => {
      const currentIdx = REPEAT_CYCLE.indexOf(state.repeatMode);
      return { repeatMode: REPEAT_CYCLE[(currentIdx + 1) % REPEAT_CYCLE.length] };
    });
  },

  addToQueue: (track) => {
    set((state) => {
      const exists = state.queue.some((item) => item.id === track.id);
      if (exists) return state;
      return { queue: [...state.queue, track] };
    });
  },

  clearPlayer: () => {
    set({
      currentTrack: null,
      queue: [],
      queueIndex: 0,
      isPlaying: false,
      positionMs: 0,
    });
  },
}));
