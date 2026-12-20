import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

export type IconName = ComponentProps<typeof Ionicons>['name'];

export interface ArtworkPalette {
  primary: string;
  secondary: string;
  glow: string;
  icon: IconName;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  genre: string;
  year: number;
  bpm: number;
  artwork: ArtworkPalette;
  thumbnailUrl?: string;
  source?: 'youtube' | 'generated';
  /** Direct full-audio URL for AI-generated songs (expo-audio). */
  audioUrl?: string;
  /** Generated lyrics / style tags, when the backend returns them. */
  lyrics?: string;
  tags?: string;
}

export interface Album {
  id: string;
  title: string;
  artist: string;
  year?: string | number | null;
  thumbnailUrl?: string;
  trackCount?: number;
  source?: 'youtube';
}

export interface Playlist {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  trackIds: string[];
  artwork: ArtworkPalette;
  isSystem?: boolean;
  updatedLabel: string;
  thumbnailUrl?: string;
  source?: 'youtube';
  trackCount?: number;
}

export interface UserProfile {
  id: string;
  displayName: string;
  handle: string;
  planLabel: string;
}

export interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scope?: string;
  tokenType: string;
}

export type RepeatMode = 'off' | 'all' | 'one';

export type AuthStatus = 'hydrating' | 'unauthenticated' | 'authenticated';
