import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import {
  aiSongToTrack,
  tunelyApi,
  type AiSongTaskStatus,
  type GenerateStatus,
} from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Track } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';
import { formatDuration } from '@/utils/format';

const POLL_INTERVAL_MS = 8_000;
const POLL_DEADLINE_MS = 5 * 60_000;

type Phase = 'idle' | 'creating' | 'polling' | 'succeeded' | 'failed';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Create AI Song: prompt/tags/title go to the Tunely backend
 * (/api/generate), which holds MUSICAPI_KEY server-side — there is
 * deliberately no key input in the app. Generation is polled every
 * ~8s for up to ~5 minutes; results play through the shared player
 * store (full audio_url via expo-audio) and can be saved to the
 * Library's AI Songs list.
 */
export default function CreateAiSongScreen() {
  const [generateStatus, setGenerateStatus] = useState<GenerateStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [prompt, setPrompt] = useState('');
  const [tags, setTags] = useState('');
  const [title, setTitle] = useState('');

  const [phase, setPhase] = useState<Phase>('idle');
  const [taskStatus, setTaskStatus] = useState<AiSongTaskStatus | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [songs, setSongs] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);

  // Bumped on unmount / new run so stale poll loops stop touching state.
  const runRef = useRef(0);
  useEffect(() => () => { runRef.current += 1; }, []);

  const busy = phase === 'creating' || phase === 'polling';
  const configured = generateStatus?.configured === true && generateStatus.available;
  const canGenerate = configured && prompt.trim().length > 0 && !busy;

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      setGenerateStatus(await tunelyApi.generateStatus());
    } catch (err) {
      setGenerateStatus(null);
      setStatusError(
        err instanceof Error ? err.message : 'Could not check AI generation status.',
      );
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    tunelyApi.generateStatus()
      .then((status) => { if (!cancelled) setGenerateStatus(status); })
      .catch((err: unknown) => {
        if (cancelled) return;
        setGenerateStatus(null);
        setStatusError(
          err instanceof Error ? err.message : 'Could not check AI generation status.',
        );
      })
      .finally(() => { if (!cancelled) setStatusLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // Elapsed clock while a generation is in flight.
  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now() - elapsedSec * 1000;
    const timer = setInterval(
      () => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
    // elapsedSec intentionally read once when busy flips on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const pollUntilDone = useCallback(async (id: string, run: number) => {
    const deadline = Date.now() + POLL_DEADLINE_MS;
    let lastError: string | null = null;
    for (;;) {
      if (runRef.current !== run) return;
      try {
        const task = await tunelyApi.pollAiSong(id);
        if (runRef.current !== run) return;
        setTaskStatus(task.status);
        lastError = null;
        if (task.status === 'succeeded') {
          const tracks = task.songs.map(aiSongToTrack);
          if (tracks.length === 0) {
            setPhase('failed');
            setError('Generation finished but returned no songs. Try a different prompt.');
            return;
          }
          setSongs(tracks);
          setPhase('succeeded');
          setError(null);
          return;
        }
        if (task.status === 'failed') {
          setPhase('failed');
          setError(task.error ?? 'Generation failed. Try again with a different prompt.');
          return;
        }
      } catch (err) {
        if (runRef.current !== run) return;
        // Transient poll failures (cold start, flaky network) retry
        // until the deadline instead of failing the whole generation.
        lastError = err instanceof Error ? err.message : 'Could not check generation status.';
      }
      if (Date.now() >= deadline) {
        setPhase('failed');
        setTimedOut(true);
        setError(
          lastError
            ? `Still generating after 5 minutes (last check: ${lastError})`
            : 'Still generating after 5 minutes. It may finish soon — check again.',
        );
        return;
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }, []);

  const handleGenerate = useCallback(async () => {
    if (!canGenerate) return;
    const run = runRef.current + 1;
    runRef.current = run;
    setPhase('creating');
    setTaskStatus(null);
    setTaskId(null);
    setSongs([]);
    setError(null);
    setTimedOut(false);
    setElapsedSec(0);
    try {
      const task = await tunelyApi.createAiSong({
        prompt: prompt.trim(),
        tags: tags.trim() || undefined,
        title: title.trim() || undefined,
        // Tags/title only take effect in custom mode upstream.
        customMode: Boolean(tags.trim() || title.trim()),
      });
      if (runRef.current !== run) return;
      if (task.status === 'succeeded' && task.songs.length > 0) {
        setSongs(task.songs.map(aiSongToTrack));
        setPhase('succeeded');
        return;
      }
      if (task.status === 'failed') {
        setPhase('failed');
        setError(task.error ?? 'Generation failed. Try again with a different prompt.');
        return;
      }
      setTaskId(task.taskId);
      setTaskStatus(task.status);
      setPhase('polling');
      await pollUntilDone(task.taskId, run);
    } catch (err) {
      if (runRef.current !== run) return;
      setPhase('failed');
      setError(err instanceof Error ? err.message : 'Could not start generation.');
    }
  }, [canGenerate, prompt, tags, title, pollUntilDone]);

  const handleCheckAgain = useCallback(async () => {
    if (!taskId || busy) return;
    const run = runRef.current + 1;
    runRef.current = run;
    setPhase('polling');
    setError(null);
    setTimedOut(false);
    setElapsedSec(0);
    await pollUntilDone(taskId, run);
  }, [taskId, busy, pollUntilDone]);

  const progressText = phase === 'creating'
    ? 'Sending your prompt to the server…'
    : taskStatus === 'pending'
      ? 'Queued — waiting for generation to start…'
      : 'Generating your song — this usually takes a minute or two…';

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
          accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={24} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.headerTitle}>Create AI Song</Text>
          <Text style={styles.headerSubtitle}>Describe it, generate it, save it to your Library</Text>
        </View>
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {statusLoading ? (
            <View style={styles.notice}>
              <ActivityIndicator size="small" color={colors.secondary} />
              <Text style={styles.noticeText}>Checking AI generation…</Text>
            </View>
          ) : statusError ? (
            <View style={[styles.notice, styles.noticeError]}>
              <Ionicons name="cloud-offline-outline" size={20} color={colors.warning} />
              <Text style={styles.noticeText}>{statusError}</Text>
              <Pressable onPress={() => void loadStatus()} hitSlop={8}
                accessibilityRole="button" accessibilityLabel="Retry status check">
                <Text style={styles.noticeAction}>Retry</Text>
              </Pressable>
            </View>
          ) : !configured ? (
            <View style={[styles.notice, styles.noticeError]}>
              <Ionicons name="sparkles-outline" size={20} color={colors.warning} />
              <Text style={styles.noticeText}>
                {generateStatus?.reason
                  ?? 'AI generation is not configured on the server — add MUSICAPI_KEY to the backend environment.'}
              </Text>
            </View>
          ) : null}

          <Text style={styles.label}>Prompt</Text>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            placeholder="A dreamy lo-fi song about monsoon rain in Hyderabad, soft piano and rain sounds…"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, styles.promptInput]}
            multiline
            editable={!busy}
            accessibilityLabel="Song prompt"
          />

          <Text style={styles.label}>Style tags (optional)</Text>
          <TextInput
            value={tags}
            onChangeText={setTags}
            placeholder="lo-fi, piano, chill, female vocals"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            editable={!busy}
            returnKeyType="next"
            accessibilityLabel="Style tags"
          />

          <Text style={styles.label}>Title (optional)</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Monsoon Letters"
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            editable={!busy}
            returnKeyType="done"
            accessibilityLabel="Song title"
          />

          <Pressable
            onPress={() => void handleGenerate()}
            disabled={!canGenerate}
            style={({ pressed }) => [
              styles.generateButton,
              !canGenerate && styles.generateDisabled,
              pressed && canGenerate && styles.pressed,
            ]}
            android_ripple={{ color: colors.secondaryMuted }}
            accessibilityRole="button"
            accessibilityLabel="Generate song"
            accessibilityState={{ disabled: !canGenerate, busy }}
          >
            {busy ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Ionicons name="sparkles" size={19} color="#fff" />
            )}
            <Text style={styles.generateText}>
              {busy ? 'Generating…' : 'Generate song'}
            </Text>
          </Pressable>

          {!configured && !statusLoading && !statusError ? (
            <Text style={styles.disabledHint}>
              Generation is disabled until the server is configured.
            </Text>
          ) : null}

          {busy ? (
            <View style={styles.progressCard}>
              <ActivityIndicator size="small" color={colors.secondary} />
              <View style={styles.progressCopy}>
                <Text style={styles.progressText}>{progressText}</Text>
                <Text style={styles.progressMeta}>
                  {formatDuration(elapsedSec * 1000)} elapsed · checking every 8 seconds
                </Text>
              </View>
            </View>
          ) : null}

          {phase === 'failed' && error ? (
            <View style={[styles.notice, styles.noticeError]}>
              <Ionicons name="alert-circle-outline" size={20} color={colors.warning} />
              <Text style={styles.noticeText}>{error}</Text>
              {timedOut && taskId ? (
                <Pressable onPress={() => void handleCheckAgain()} hitSlop={8}
                  accessibilityRole="button" accessibilityLabel="Check generation again">
                  <Text style={styles.noticeAction}>Check again</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {songs.length > 0 ? (
            <>
              <Text style={styles.resultsHeading}>
                {songs.length === 1 ? 'Your song' : 'Your songs'}
              </Text>
              {songs.map((track) => (
                <GeneratedSongCard key={track.id} track={track} queue={songs} />
              ))}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function GeneratedSongCard({ track, queue }: { track: Track; queue: Track[] }) {
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const isCurrent = usePlayerStore((s) => s.currentTrack?.id === track.id);
  const isPlaying = usePlayerStore(
    (s) => s.isPlaying && s.currentTrack?.id === track.id,
  );
  const positionMs = usePlayerStore(
    (s) => (s.currentTrack?.id === track.id ? s.positionMs : 0),
  );
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const playbackError = usePlayerStore(
    (s) => (s.currentTrack?.id === track.id ? s.playbackError : null),
  );
  const saved = useLibraryStore((s) => s.generatedTrackIds.includes(track.id));
  const saveGeneratedTrack = useLibraryStore((s) => s.saveGeneratedTrack);

  const playable = Boolean(track.audioUrl);
  const durationMs = track.durationMs > 0 ? track.durationMs : 0;
  const progress = isCurrent && durationMs > 0
    ? Math.min(1, Math.max(0, positionMs / durationMs))
    : 0;

  const handlePlayPause = () => {
    if (!playable) return;
    if (isCurrent) togglePlayPause();
    else playTrack(track, queue);
  };

  return (
    <View style={styles.songCard}>
      <View style={styles.songRow}>
        {track.thumbnailUrl ? (
          <Image
            source={{ uri: squareArtworkUrl(track.thumbnailUrl, 192) }}
            style={styles.songArt}
            resizeMode="cover"
          />
        ) : (
          <ArtworkTile artwork={track.artwork} size={76} borderRadius={12} showRing={false} />
        )}
        <View style={styles.songMeta}>
          <Text numberOfLines={2} style={styles.songTitle}>{track.title}</Text>
          <Text numberOfLines={1} style={styles.songSubtitle}>
            {[
              track.tags,
              durationMs > 0 ? formatDuration(durationMs) : null,
              'AI generated',
            ].filter(Boolean).join(' · ')}
          </Text>
          {isCurrent ? (
            <Text style={styles.songPosition}>
              {formatDuration(positionMs)}
              {durationMs > 0 ? ` / ${formatDuration(durationMs)}` : ''}
            </Text>
          ) : null}
        </View>
      </View>

      {isCurrent ? (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
        </View>
      ) : null}

      {playbackError ? <Text style={styles.songError}>{playbackError}</Text> : null}
      {!playable ? (
        <Text style={styles.songError}>No audio URL was returned for this song.</Text>
      ) : null}

      <View style={styles.songActions}>
        <Pressable
          onPress={handlePlayPause}
          disabled={!playable}
          style={({ pressed }) => [
            styles.playButton,
            !playable && styles.generateDisabled,
            pressed && playable && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        >
          <Ionicons name={isPlaying ? 'pause' : 'play'} size={18} color="#fff" />
          <Text style={styles.playText}>{isPlaying ? 'Pause' : 'Play'}</Text>
        </Pressable>

        {isCurrent ? (
          <Pressable
            onPress={() => router.push('/player')}
            style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Open player"
          >
            <Ionicons name="expand-outline" size={17} color={colors.textPrimary} />
            <Text style={styles.secondaryText}>Player</Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={() => saveGeneratedTrack(track)}
          disabled={saved}
          style={({ pressed }) => [
            styles.secondaryButton,
            saved && styles.savedButton,
            pressed && !saved && styles.pressed,
          ]}
          accessibilityRole="button"
          accessibilityLabel={saved ? 'Saved to Library' : `Save ${track.title} to Library`}
          accessibilityState={{ disabled: saved }}
        >
          <Ionicons
            name={saved ? 'checkmark-circle' : 'bookmark-outline'}
            size={17}
            color={saved ? colors.secondary : colors.textPrimary}
          />
          <Text style={[styles.secondaryText, saved && styles.savedText]}>
            {saved ? 'Saved' : 'Save to Library'}
          </Text>
        </Pressable>
      </View>

      {track.lyrics ? (
        <>
          <Pressable
            onPress={() => setLyricsOpen((v) => !v)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={lyricsOpen ? 'Hide lyrics' : 'Show lyrics'}
          >
            <Text style={styles.lyricsToggle}>
              {lyricsOpen ? 'Hide lyrics' : 'Show lyrics'}
            </Text>
          </Pressable>
          {lyricsOpen ? <Text style={styles.lyrics}>{track.lyrics}</Text> : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.lg,
  },
  backButton: {
    width: 38, height: 38, borderRadius: radii.pill,
    backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center',
  },
  headerCopy: { flex: 1, gap: 2 },
  headerTitle: { ...typography.title, color: colors.textPrimary },
  headerSubtitle: { ...typography.caption, color: colors.textSecondary },
  content: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl, gap: spacing.md },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    padding: spacing.lg, borderRadius: radii.lg,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderSubtle,
  },
  noticeError: { backgroundColor: 'rgba(255,159,10,0.10)' },
  noticeText: { ...typography.body, color: colors.textPrimary, flex: 1, lineHeight: 19 },
  noticeAction: { ...typography.subtitle, color: colors.accent, fontWeight: '700' },
  label: {
    ...typography.caption, color: colors.textSecondary, fontWeight: '700',
    textTransform: 'uppercase', letterSpacing: 0.6, marginTop: spacing.sm,
  },
  input: {
    backgroundColor: colors.surface, borderRadius: radii.md, borderWidth: 1,
    borderColor: colors.border, paddingHorizontal: spacing.md,
    paddingVertical: spacing.md, color: colors.textPrimary, ...typography.body,
  },
  promptInput: { minHeight: 110, textAlignVertical: 'top' },
  generateButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: spacing.sm, marginTop: spacing.md,
    paddingVertical: spacing.lg, borderRadius: radii.pill,
    backgroundColor: colors.secondary,
  },
  generateDisabled: { opacity: 0.45 },
  generateText: { ...typography.subtitle, color: '#fff', fontWeight: '700', fontSize: 16 },
  disabledHint: { ...typography.caption, color: colors.textMuted, textAlign: 'center' },
  progressCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    padding: spacing.lg, borderRadius: radii.lg,
    backgroundColor: colors.secondaryMuted,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  progressCopy: { flex: 1, gap: 2 },
  progressText: { ...typography.body, color: colors.textPrimary, fontWeight: '600' },
  progressMeta: { ...typography.caption, color: colors.textSecondary },
  resultsHeading: { ...typography.section, color: colors.textPrimary, marginTop: spacing.md },
  songCard: {
    gap: spacing.md, padding: spacing.lg, borderRadius: radii.xl,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderSubtle,
  },
  songRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  songArt: { width: 76, height: 76, aspectRatio: 1, borderRadius: 12, backgroundColor: '#111' },
  songMeta: { flex: 1, gap: 3 },
  songTitle: { ...typography.subtitle, fontSize: 16, color: colors.textPrimary },
  songSubtitle: { ...typography.caption, color: colors.textSecondary },
  songPosition: {
    ...typography.caption, color: colors.secondary, fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 4, borderRadius: 2, backgroundColor: colors.surfacePressed, overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 2, backgroundColor: colors.secondary },
  songError: { ...typography.caption, color: colors.warning, lineHeight: 17 },
  songActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  playButton: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2,
    borderRadius: radii.pill, backgroundColor: colors.secondary,
  },
  playText: { ...typography.subtitle, color: '#fff', fontWeight: '700' },
  secondaryButton: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2,
    borderRadius: radii.pill, backgroundColor: colors.surfaceElevated,
  },
  secondaryText: { ...typography.subtitle, color: colors.textPrimary },
  savedButton: { backgroundColor: colors.secondaryMuted },
  savedText: { color: colors.secondary },
  lyricsToggle: { ...typography.caption, color: colors.accent, fontWeight: '700' },
  lyrics: { ...typography.body, color: colors.textSecondary, lineHeight: 20 },
  pressed: { opacity: 0.85 },
});
