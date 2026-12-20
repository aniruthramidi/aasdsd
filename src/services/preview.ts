import type { Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

export interface PreviewResult {
  previewUrl: string;
  artworkUrl: string | null;
  matchedTitle: string;
  matchedArtist: string;
}

function clean(value: string): string {
  return value
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(official|video|audio|lyric|lyrics|full song|hd|4k)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const cache = new Map<string, PreviewResult>();

interface ItunesHit {
  previewUrl?: string;
  artworkUrl100?: string;
  trackName?: string;
  artistName?: string;
}

/**
 * Legal 30-second preview via Apple's public iTunes Search API.
 * Tries title+artist in the IN store, then title-only, then the
 * default store, preferring a result whose track/artist match.
 * Failures are NOT cached, so a retry (play tap / Retry) can succeed
 * after a network hiccup instead of staying silent for the session.
 */
export async function findPreview(track: Track): Promise<PreviewResult | null> {
  const cached = cache.get(track.id);
  if (cached) return cached;
  const title = clean(track.title);
  const artist = clean(track.artist.split(/[,&]| feat\.?| ft\.?/i)[0] ?? '');
  const attempts: { term: string; country?: string }[] = [
    { term: `${title} ${artist}`.trim(), country: 'IN' },
    { term: title, country: 'IN' },
    { term: `${title} ${artist}`.trim() },
    { term: title },
  ];
  let fallback: PreviewResult | null = null;
  for (const attempt of attempts) {
    if (!attempt.term) continue;
    try {
      const params = new URLSearchParams({
        term: attempt.term, entity: 'song', limit: '10',
        ...(attempt.country ? { country: attempt.country } : {}),
      });
      const res = await fetch(`https://itunes.apple.com/search?${params}`);
      if (!res.ok) continue;
      const data = (await res.json()) as { results?: ItunesHit[] };
      for (const hit of data.results ?? []) {
        if (!hit.previewUrl) continue;
        const result: PreviewResult = {
          previewUrl: hit.previewUrl,
          artworkUrl: squareArtworkUrl(hit.artworkUrl100, 600) ?? null,
          matchedTitle: hit.trackName ?? title,
          matchedArtist: hit.artistName ?? artist,
        };
        fallback ??= result;
        const name = (hit.trackName ?? '').toLowerCase();
        const singer = (hit.artistName ?? '').toLowerCase();
        const titleHit = title.length > 0
          && (name.includes(title.toLowerCase())
            || title.toLowerCase().includes(name));
        const artistHit = artist.length === 0
          || singer.includes(artist.toLowerCase());
        if (titleHit && artistHit) {
          cache.set(track.id, result);
          return result;
        }
      }
    } catch {
      // Network hiccup: try the next attempt, never cache the failure.
    }
  }
  if (fallback) cache.set(track.id, fallback);
  return fallback;
}

/** Square, high-res cover URL (see utils/artwork). */
export function highResArtwork(url?: string): string | undefined {
  return squareArtworkUrl(url);
}
