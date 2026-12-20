import { useEffect, useRef } from 'react';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { findPreview } from '@/services/preview';
import { usePlayerStore } from '@/stores/usePlayerStore';

/**
 * Headless legal 30s-preview audio (iTunes previewUrl via expo-audio).
 * Mounted once at root. Fallback only: the full song plays in the visible
 * official YouTube embed by default, and this preview runs only when that
 * embed errors (playbackMode === 'preview').
 */
export function PreviewAudioPlayer() {
  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playbackMode = usePlayerStore((s) => s.playbackMode);
  const playbackNonce = usePlayerStore((s) => s.playbackNonce);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTargetMs = usePlayerStore((s) => s.seekTargetMs);
  const volume = usePlayerStore((s) => s.volume);
  const loadedForRef = useRef<string>('');

  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/immutability
    player.volume = usePlayerStore.getState().volume;
  }, [player]);

  // Load preview for each new track in preview mode.
  useEffect(() => {
    if (!currentTrack || currentTrack.source !== 'youtube') return;
    if (playbackMode !== 'preview') {
      player.pause();
      loadedForRef.current = '';
      return;
    }
    const key = `${currentTrack.id}-${playbackNonce}`;
    if (loadedForRef.current === key) return;
    loadedForRef.current = key;
    const store = usePlayerStore.getState();
    store.setPreviewState('loading', null);
    let cancelled = false;
    void findPreview(currentTrack).then((preview) => {
      if (cancelled) return;
      const s = usePlayerStore.getState();
      if (s.currentTrack?.id !== currentTrack.id) return;
      if (!preview) {
        // Embed already failed and there is no legal preview either:
        // say so honestly instead of bouncing back to the broken embed.
        s.setPreviewState('unavailable', null);
        s.setPlaybackError(
          'The YouTube embed could not play this track and no 30-second preview is available. Open it in YouTube instead.',
        );
        return;
      }
      s.setPreviewState('ready', preview.artworkUrl);
      player.replace({ uri: preview.previewUrl });
      player.volume = usePlayerStore.getState().volume;
      if (usePlayerStore.getState().isPlaying) player.play();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id, playbackNonce, playbackMode]);

  // Play/pause sync.
  useEffect(() => {
    if (playbackMode !== 'preview' || !currentTrack) return;
    if (isPlaying) {
      // eslint-disable-next-line react-hooks/immutability
      player.volume = usePlayerStore.getState().volume;
      player.play();
    } else {
      player.pause();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, playbackMode, status.isLoaded]);

  // Volume slider (player screen).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    player.volume = volume;
  }, [player, volume]);

  // Seek sync (preview timeline).
  useEffect(() => {
    if (seekNonce === 0 || playbackMode !== 'preview') return;
    void player.seekTo(seekTargetMs / 1000).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekNonce]);

  // Position + finish.
  useEffect(() => {
    if (playbackMode !== 'preview') return;
    if (status.didJustFinish) {
      usePlayerStore.getState().handleEmbedEnded();
      return;
    }
    if (status.isLoaded) {
      usePlayerStore
        .getState()
        .setPositionFromEmbed(
          Math.round(status.currentTime * 1000),
          status.duration > 0 ? Math.round(status.duration * 1000) : undefined,
        );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.currentTime, status.didJustFinish, status.isLoaded, playbackMode]);

  return null;
}
