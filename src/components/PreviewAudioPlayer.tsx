import { useEffect, useRef } from 'react';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { AUDIO_MODE_INFO, ensureAudioMode } from '@/services/audioDiagnostics';
import { findPreview } from '@/services/preview';
import { usePlayerStore } from '@/stores/usePlayerStore';

/**
 * Headless expo-audio playback, mounted once at root. Two sources:
 * - 'preview' mode: legal 30s iTunes preview for YouTube tracks (the
 *   DEFAULT; square artwork, no video screen — the visible official
 *   embed only appears on 'Full song', playbackMode === 'youtube').
 * - 'generated' mode: the full audio_url of an AI-generated song.
 * - 'free' mode: the full CC/public-domain audio file (Free Music).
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
  const retriedForRef = useRef<string>('');
  const currentUriRef = useRef<string | null>(null);

  // playsInSilentMode:true maps to AVAudioSession .playback on iOS, so
  // audio plays with the silent switch on. Re-asserted on every load
  // (below) too — an interruption can deactivate the session, and a
  // swallowed failure here used to mean silent playback with no clue.
  useEffect(() => {
    ensureAudioMode()
      .then(() => usePlayerStore.getState().setAudioModeInfo(AUDIO_MODE_INFO))
      .catch((err: unknown) => {
        usePlayerStore.getState().setAudioModeInfo(
          `Audio mode failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      });
    // eslint-disable-next-line react-hooks/immutability
    player.volume = usePlayerStore.getState().volume;
  }, [player]);

  // Load audio for each new track in an expo-audio mode.
  // eslint-disable-next-line react-hooks/immutability -- expo-audio player is imperative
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
    retriedForRef.current = '';
    void ensureAudioMode().catch(() => {});
    if (currentTrack.source === 'generated' || currentTrack.source === 'free') {
      const store = usePlayerStore.getState();
      if (!currentTrack.audioUrl) {
        store.setPreviewState('unavailable', null);
        store.setPlaybackError(currentTrack.source === 'free'
          ? 'This Free Music track has no audio URL to play.'
          : 'This AI song has no audio URL to play.');
        return;
      }
      store.setPreviewState('ready', null);
      currentUriRef.current = currentTrack.audioUrl;
      player.replace({ uri: currentTrack.audioUrl });
      // eslint-disable-next-line react-hooks/immutability
      player.volume = Math.max(usePlayerStore.getState().volume, 0.05);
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
          'No 30-second preview found for this track. Tap Full song to play it in the YouTube player, or tap play to retry.',
        );
        return;
      }
      s.setPreviewState('ready', preview.artworkUrl);
      currentUriRef.current = preview.previewUrl;
      player.replace({ uri: preview.previewUrl });
      player.volume = Math.max(usePlayerStore.getState().volume, 0.05);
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
      void ensureAudioMode().catch(() => {});
      // eslint-disable-next-line react-hooks/immutability
      player.volume = Math.max(usePlayerStore.getState().volume, 0.05);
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
    if (status.error) {
      const store = usePlayerStore.getState();
      const errorSource = store.currentTrack?.source;
      const key = `${store.currentTrack?.id}-${store.playbackNonce}`;
      // One automatic retry (fresh audio mode + reload) before giving
      // up visibly — transient network/session failures are common.
      if (currentUriRef.current && retriedForRef.current !== key) {
        retriedForRef.current = key;
        const uri = currentUriRef.current;
        void ensureAudioMode()
          .catch(() => {})
          .then(() => {
            player.replace({ uri });
            player.volume = Math.max(usePlayerStore.getState().volume, 0.05);
            if (usePlayerStore.getState().isPlaying) player.play();
          });
        return;
      }
      store.setPreviewState('unavailable', null);
      store.setPlaybackError(
        errorSource === 'free'
          ? 'Could not play this Free Music track — its audio link may be unavailable. Try another track.'
          : errorSource === 'generated'
            ? 'Could not play this AI song — its audio link may have expired. Generate or save it again.'
            : 'Preview playback failed — check your connection and tap play to retry, or tap Full song.',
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
