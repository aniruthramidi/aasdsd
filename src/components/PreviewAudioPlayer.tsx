import { useEffect, useRef } from 'react';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { findPreview } from '@/services/preview';
import { usePlayerStore } from '@/stores/usePlayerStore';

/**
 * Headless legal 30s-preview audio (iTunes previewUrl via expo-audio).
 * Mounted once at root. This is the DEFAULT playback (square artwork, no
 * YouTube video screen); the visible official embed only appears when
 * the user taps 'Full song' (playbackMode === 'youtube').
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
        // No legal preview for this track: say so honestly and point to
        // the explicit 'Full song' button instead of auto-showing video.
        s.setPreviewState('unavailable', null);
        s.setPlaybackError(
          'No 30-second preview is available for this track. Tap Full song to play it in the YouTube player.',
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
