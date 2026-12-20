import { useCallback, useEffect, useState } from 'react';
import { tunelyApi, type LyricLine, type LyricsResult } from '@/services/api';
import type { Track } from '@/types/music';

export type LyricsStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface LyricsState {
  status: LyricsStatus;
  result: LyricsResult | null;
  lines: LyricLine[];
  /** Index of the line at the current playback position, or -1. */
  activeIndex: number;
  retry: () => void;
}

// Shared across the player and the Lyrics tab so a track fetched in one
// place is instant in the other. Errors are not cached, so retry works.
const lyricsCache = new Map<string, LyricsResult>();

/**
 * Fetch (and cache) lyrics for a track. Fetching only starts while
 * `enabled` is true — the player passes its lyrics toggle, the Lyrics
 * tab is always enabled. Unavailable lyrics are a ready result with
 * `result.available === false`, not an error.
 */
export function useLyrics(
  track: Pick<Track, 'id' | 'title' | 'artist'> | null,
  positionMs: number,
  enabled = true,
): LyricsState {
  const [fetched, setFetched] = useState<{
    trackId: string;
    status: 'ready' | 'error';
    result: LyricsResult | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  const trackId = track?.id;
  const title = track?.title;
  const artist = track?.artist;

  useEffect(() => {
    if (!enabled || !trackId || !title) return;
    if (lyricsCache.has(trackId)) return;
    let cancelled = false;
    tunelyApi
      .lyrics({ id: trackId, title, artist: artist ?? '' })
      .then((result) => {
        lyricsCache.set(trackId, result);
        if (!cancelled) setFetched({ trackId, status: 'ready', result });
      })
      .catch(() => {
        if (!cancelled) setFetched({ trackId, status: 'error', result: null });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, trackId, title, artist, attempt]);

  const retry = useCallback(() => {
    if (trackId) lyricsCache.delete(trackId);
    setFetched(null);
    setAttempt((value) => value + 1);
  }, [trackId]);

  if (!trackId) {
    return { status: 'idle', result: null, lines: [], activeIndex: -1, retry };
  }

  const cached = lyricsCache.get(trackId);
  const current =
    fetched?.trackId === trackId
      ? fetched
      : cached
        ? { trackId, status: 'ready' as const, result: cached }
        : null;

  const lines = current?.result?.lines ?? [];
  const activeIndex = lines.reduce(
    (active, line, index) => (line.startMs != null && positionMs >= line.startMs ? index : active),
    -1,
  );

  return {
    status: current ? current.status : enabled ? 'loading' : 'idle',
    result: current?.result ?? null,
    lines,
    activeIndex,
    retry,
  };
}
