import { useEffect, useRef } from 'react';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { findPreview } from '@/services/preview';
import { usePlayerStore } from '@/stores/usePlayerStore';

/**
 * Headless expo-audio playback, mounted once at root. Two sources:
 * - 'preview' mode: legal 30s iTunes preview for YouTube tracks (the
 *   DEFAULT; square artwork, no video screen — the visible official
 *   embed only appears on 'Full song', playbackMode === 'youtube').
 * - 'generated' mode: the full audio_url of an AI-generated song.
 * Both drive the shared player store, so mini-player / player-screen
 * play, pause, seek, volume and skip work the same for either.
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

  // Load audio for each new track in an expo-audio mode.
  useEffect(() => {
    if (!currentTrack) {
      player.pause();
      loadedForRef.current = '';
      return;
    }
    if (playbackMode === 'youtube') {
      player.pause();
      loadedForRef.current = '';
      return;
    }
    const key = `${currentTrack.id}-${playbackNonce}`;
    if (loadedForRef.current === key) return;
    loadedForRef.current = key;
    if (currentTrack.source === 'generated') {
      const store = usePlayerStore.getState();
      if (!currentTrack.audioUrl) {
        store.setPreviewState('unavailable', null);
        store.setPlaybackError('This AI song has no audio URL to play.');
        return;
      }
      store.setPreviewState('ready', null);
      player.replace({ uri: currentTrack.audioUrl });
      // Volume is (re)applied by the play/pause sync effect on load.
      if (usePlayerStore.getState().isPlaying) player.play();
      return;
    }
    if (currentTrack.source !== 'youtube') return;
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
    if (playbackMode === 'youtube' || !currentTrack) return;
    if (isPlaying) {
      // eslint-disable-next-line react-hooks/immutability
      player.volume = usePlayerStore.getState().volume;
      if (status.didJustFinish) {
        // Replay from the top instead of sitting at the end.
        void player.seekTo(0).then(() => player.play()).catch(() => {});
      } else {
        player.play();
      }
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

  // Seek sync (expo-audio timeline).
  useEffect(() => {
    if (seekNonce === 0 || playbackMode === 'youtube') return;
    void player.seekTo(seekTargetMs / 1000).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekNonce]);

  // Position + finish.
  useEffect(() => {
    if (playbackMode === 'youtube') return;
    if (status.error && usePlayerStore.getState().currentTrack?.source === 'generated') {
      usePlayerStore.getState().setPlaybackError(
        'Could not play this AI song — its audio link may have expired. Generate or save it again.',
      );
      return;
    }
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
  }, [status.currentTime, status.didJustFinish, status.isLoaded, status.error, playbackMode]);

  return null;
}
