import { tunelyApi } from '@/services/api';
import type { Track } from '@/types/music';
import { getBackendUrl } from '@/stores/useSettingsStore';

export type MusicSearchResult = {
  tracks: Track[];
  provider: 'free-music' | 'demo';
  notice: string | null;
};

export interface MusicSearchProvider {
  search(query: string): Promise<MusicSearchResult>;
}

const DEMO_TRACKS: Track[] = [
  {
    id: 'demo:blue-hour', title: 'Blue Hour', artist: 'The Quiet North', album: 'Field Notes',
    durationMs: 218000, genre: 'Indie folk', year: 2024, bpm: 92,
    artwork: { primary: '#183B3A', secondary: '#3B7770', glow: '#4B9385', icon: 'musical-notes' },
    source: 'free', freeSource: 'demo', license: 'Demo listing — no audio provided',
  },
  {
    id: 'demo:glass-garden', title: 'Glass Garden', artist: 'Mira Sol', album: 'Soft Geometry',
    durationMs: 194000, genre: 'Ambient', year: 2023, bpm: 78,
    artwork: { primary: '#293943', secondary: '#526D7A', glow: '#7795A0', icon: 'musical-notes' },
    source: 'free', freeSource: 'demo', license: 'Demo listing — no audio provided',
  },
  {
    id: 'demo:open-water', title: 'Open Water', artist: 'Common Field', album: 'Low Tide',
    durationMs: 241000, genre: 'Instrumental', year: 2022, bpm: 84,
    artwork: { primary: '#173747', secondary: '#256B83', glow: '#4B91A6', icon: 'musical-notes' },
    source: 'free', freeSource: 'demo', license: 'Demo listing — no audio provided',
  },
  {
    id: 'demo:after-rain', title: 'After Rain', artist: 'Lina Vale', album: 'Small Weather',
    durationMs: 206000, genre: 'Acoustic', year: 2024, bpm: 101,
    artwork: { primary: '#39352E', secondary: '#82734E', glow: '#A78D5B', icon: 'musical-notes' },
    source: 'free', freeSource: 'demo', license: 'Demo listing — no audio provided',
  },
];

const demoProvider: MusicSearchProvider = {
  async search(query) {
    const needle = query.trim().toLocaleLowerCase();
    return {
      provider: 'demo',
      notice: 'Demo catalog only. Connect a licensed catalog provider to search real music.',
      tracks: DEMO_TRACKS.filter((track) =>
        `${track.title} ${track.artist} ${track.album} ${track.genre}`.toLocaleLowerCase().includes(needle)),
    };
  },
};

/**
 * Uses Tunely's existing Free Music API: CC/public-domain full tracks and
 * licensed partner previews. Falls back to clearly-labeled demo metadata;
 * demo tracks intentionally contain no playable URL.
 */
export const musicSearchProvider: MusicSearchProvider = {
  async search(query) {
    if (!getBackendUrl()) return demoProvider.search(query);
    const response = await tunelyApi.freeMusicSearch('all', query, 30);
    if (response.tracks.length > 0) {
      return {
        tracks: response.tracks,
        provider: 'free-music',
        notice: 'Creative Commons/public-domain tracks and licensed previews. Check each track’s license and attribution before reuse.',
      };
    }
    return {
      ...(await demoProvider.search(query)),
      notice: response.error || Object.keys(response.errors).length > 0
        ? 'The connected catalog is unavailable right now. Showing demo listings without audio.'
        : 'No licensed tracks matched. Showing demo listings without audio.',
    };
  },
};

const OPEN_LICENSE_URL = /^\/(?:licenses\/(?:by|by-nc|by-nc-nd|by-nc-sa|by-nd|by-sa)\/\d+(?:\.\d+)*|publicdomain\/(?:zero|mark)\/1\.0)\/?$/i;

function hasRecognizedOpenLicense(licenseUrl?: string): boolean {
  if (!licenseUrl) return false;
  try {
    const parsed = new URL(licenseUrl);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:')
      && ['creativecommons.org', 'www.creativecommons.org'].includes(parsed.hostname)
      && OPEN_LICENSE_URL.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function canPlayTrack(track: Track): boolean {
  if (track.source !== 'free' || !track.audioUrl || !track.license || !track.sourceUrl) return false;

  const openLicenseSources = ['openverse', 'archive', 'ccmixter', 'freesound', 'musopen'];
  const licensedPreviewSources = ['napster', '7digital'];
  return (openLicenseSources.includes(track.freeSource ?? '')
      && hasRecognizedOpenLicense(track.licenseUrl))
    || (licensedPreviewSources.includes(track.freeSource ?? '') && track.previewOnly === true);
}
