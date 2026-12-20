import type { Track } from '@/types/music';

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

const cache = new Map<string, PreviewResult | null>();

/** Legal 30-second preview via Apple's public iTunes Search API. */
export async function findPreview(track: Track): Promise<PreviewResult | null> {
  if (cache.has(track.id)) return cache.get(track.id) ?? null;
  const title = clean(track.title);
  const artist = clean(track.artist.split(/[,&]| feat\.?| ft\.?/i)[0] ?? '');
  const term = encodeURIComponent(`${title} ${artist}`.trim());
  let result: PreviewResult | null = null;
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${term}&entity=song&limit=5&country=IN`,
    );
    const data = (await res.json()) as {
      results?: {
        previewUrl?: string;
        artworkUrl100?: string;
        trackName?: string;
        artistName?: string;
      }[];
    };
    const hit = (data.results ?? []).find((r) => r.previewUrl);
    if (hit?.previewUrl) {
      result = {
        previewUrl: hit.previewUrl,
        artworkUrl: hit.artworkUrl100
          ? hit.artworkUrl100.replace('100x100', '600x600')
          : null,
        matchedTitle: hit.trackName ?? title,
        matchedArtist: hit.artistName ?? artist,
      };
    }
  } catch {
    result = null;
  }
  cache.set(track.id, result);
  return result;
}

export function highResArtwork(url?: string): string | undefined {
  if (!url) return undefined;
  return url
    .replace(/=w\d+-h\d+[^/]*/, '=w544-h544-l90-rj')
    .replace(/\/w\d+-h\d+[^/]*/, '/w544-h544-l90-rj');
}
