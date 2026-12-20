import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, AppState, Image, Pressable, RefreshControl,
  ScrollView, StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TidalCard } from '@/components/TidalCard';
import { WrappedCard } from '@/components/WrappedCard';
import { tunelyApi } from '@/services/api';
import { playTestTone } from '@/services/audioDiagnostics';
import { useAuthStore } from '@/stores/useAuthStore';
import { useDiscordStore } from '@/stores/useDiscordStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useOnboardingStore } from '@/stores/useOnboardingStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { DEFAULT_BACKEND_URL, useSettingsStore } from '@/stores/useSettingsStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

export default function ProfileScreen() {
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const playlistsCount = useLibraryStore((s) => s.playlists.length);
  const likedCount = useLibraryStore((s) => s.likedTrackIds.length);
  const resetLibrary = useLibraryStore((s) => s.resetLibrary);
  const queueCount = usePlayerStore((s) => s.queue.length);
  const volume = usePlayerStore((s) => s.volume);
  const audioModeInfo = usePlayerStore((s) => s.audioModeInfo);
  const playbackError = usePlayerStore((s) => s.playbackError);
  const [testSoundNote, setTestSoundNote] = useState<string | null>(null);
  const clearPlayer = usePlayerStore((s) => s.clearPlayer);
  const backendUrl = useSettingsStore((s) => s.backendUrl);
  const setBackendUrl = useSettingsStore((s) => s.setBackendUrl);
  const favouriteArtists = useOnboardingStore((s) => s.favouriteArtists);
  const preferredLanguages = useOnboardingStore((s) => s.languages);
  const resetOnboarding = useOnboardingStore((s) => s.reset);

  const discordLinked = useDiscordStore((s) => s.linked);
  const discordConfigured = useDiscordStore((s) => s.configured);
  const discordUser = useDiscordStore((s) => s.user);
  const discordLinkState = useDiscordStore((s) => s.linkState);
  const discordError = useDiscordStore((s) => s.error);
  const presenceEnabled = useDiscordStore((s) => s.presenceEnabled);
  const refreshDiscordStatus = useDiscordStore((s) => s.refreshStatus);
  const setPresenceEnabled = useDiscordStore((s) => s.setPresenceEnabled);
  const unlinkDiscordAccount = useDiscordStore((s) => s.unlink);

  const [draftUrl, setDraftUrl] = useState(backendUrl);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [linkingDiscord, setLinkingDiscord] = useState(false);
  const [unlinkingDiscord, setUnlinkingDiscord] = useState(false);

  const [prevBackendUrl, setPrevBackendUrl] = useState(backendUrl);
  if (prevBackendUrl !== backendUrl) {
    setPrevBackendUrl(backendUrl);
    setDraftUrl(backendUrl);
  }
  // Discord status on mount, and again when returning to the app
  // (e.g. after finishing Discord sign-in in the browser).
  useEffect(() => {
    void refreshDiscordStatus();
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') void refreshDiscordStatus();
    });
    return () => subscription.remove();
  }, [refreshDiscordStatus]);

  const saveUrl = async () => {
    setSaving(true); setSaveNote(null);
    await setBackendUrl(draftUrl);
    // Give the store a tick, then verify reachability.
    setTimeout(async () => {
      try {
        if (draftUrl.trim()) {
          await tunelyApi.health();
          setSaveNote('Saved — backend reachable ✓');
        } else {
          setSaveNote('Reset to the default Tunely backend.');
        }
      } catch (err) {
        setSaveNote(err instanceof Error ? err.message : 'Saved, but backend not reachable yet.');
      } finally {
        setSaving(false);
        void refreshDiscordStatus();
      }
    }, 50);
  };

  const startDiscordLinking = async () => {
    setLinkingDiscord(true);
    try {
      // Backend may return { url } or redirect; the API client
      // resolves either into the URL to open.
      const url = await tunelyApi.discordStartUrl();
      await Linking.openURL(url);
    } catch (err) {
      Alert.alert(
        'Discord linking unavailable',
        err instanceof Error ? err.message : 'Try again later.',
      );
      void refreshDiscordStatus();
    } finally {
      setLinkingDiscord(false);
    }
  };

  const confirmUnlinkDiscord = () => {
    Alert.alert(
      'Unlink Discord?',
      'Rich Presence will stop and Tunely will forget the linked account.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unlink',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setUnlinkingDiscord(true);
              try {
                await unlinkDiscordAccount();
              } catch (err) {
                Alert.alert(
                  'Could not unlink',
                  err instanceof Error ? err.message : 'Try again later.',
                );
                void refreshDiscordStatus();
              } finally {
                setUnlinkingDiscord(false);
              }
            })();
          },
        },
      ],
    );
  };

  const initials = (user?.displayName ?? 'T').split(' ')
    .map((part) => part[0]).join('').slice(0, 2).toUpperCase();

  const discordStatusLabel = discordLinked
    ? 'Linked ✓'
    : discordLinkState === 'unknown'
      ? 'Checking…'
      : discordLinkState === 'unreachable'
        ? 'Backend unreachable'
        : discordConfigured === false
          ? 'Not set up on server'
          : 'Not linked';

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing}
            onRefresh={async () => { setRefreshing(true); await refreshDiscordStatus(); setRefreshing(false); }}
            tintColor={colors.accent} colors={[colors.accent]} />
        }>
        <ScreenHeader title="Profile" subtitle="Account, backend, Discord, and TIDAL" />
        <WrappedCard />

        <View style={styles.profileCard}>
          {discordLinked && discordUser?.avatarUrl ? (
            <Image source={{ uri: discordUser.avatarUrl }} style={styles.avatarImage}
              accessibilityLabel="Discord avatar" />
          ) : (
            <View style={styles.avatar}><Text style={styles.avatarText}>{initials}</Text></View>
          )}
          <View style={styles.profileMeta}>
            <Text style={styles.displayName}>{user?.displayName ?? 'Aniruth Reddy'}</Text>
            <Text style={styles.handle}>
              {discordLinked && discordUser?.username
                ? `@${discordUser.username} on Discord`
                : user?.handle ?? 'Playlists and likes stay on this device'}
            </Text>
            <View style={styles.badge}>
              <View style={[styles.badgeDot,
                { backgroundColor: colors.accent }]} />
              <Text style={styles.badgeText}>{user?.planLabel ?? 'Local library'}</Text>
            </View>
          </View>
        </View>

        <View style={styles.statsRow}>
          <StatCard label="Liked" value={String(likedCount)} />
          <StatCard label="Playlists" value={String(playlistsCount)} />
          <StatCard label="In Queue" value={String(queueCount)} />
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>PERSONALIZATION</Text>
          <Text style={styles.helper}>
            {favouriteArtists.length > 0 || preferredLanguages.length > 0
              ? [
                  favouriteArtists.length > 0
                    ? `Artists: ${favouriteArtists.map((a) => a.name).join(', ')}`
                    : null,
                  preferredLanguages.length > 0
                    ? `Languages: ${preferredLanguages.join(', ')}`
                    : null,
                ]
                  .filter(Boolean)
                  .join('\n')
              : 'No favourite artists or languages chosen yet. They personalise your home feed.'}
          </Text>
          <View style={styles.rowActions}>
            <Pressable
              onPress={() =>
                router.push({ pathname: '/(onboarding)', params: { mode: 'edit' } })
              }
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Edit preferences"
            >
              <Ionicons name="options-outline" size={18} color={colors.accentText} />
              <Text style={styles.primaryBtnText}>Edit preferences</Text>
            </Pressable>
            <Pressable
              onPress={() =>
                router.push({ pathname: '/(onboarding)', params: { mode: 'redo' } })
              }
              style={styles.ghostBtn}
              accessibilityRole="button"
              accessibilityLabel="Redo onboarding"
            >
              <Text style={styles.ghostBtnText}>Redo onboarding</Text>
            </Pressable>
          </View>
          <Pressable
            onPress={() =>
              Alert.alert(
                'Reset onboarding?',
                'Your favourite artists and languages will be cleared and onboarding will run again.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Reset',
                    style: 'destructive',
                    onPress: () => void resetOnboarding(),
                  },
                ],
              )
            }
            style={styles.ghostBtn}
            accessibilityRole="button"
            accessibilityLabel="Reset onboarding"
          >
            <Text style={styles.resetText}>Reset onboarding</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>AUDIO</Text>
          <Text style={styles.helper}>
            {audioModeInfo} · App volume {Math.round(volume * 100)}%
          </Text>
          {playbackError ? (
            <Text style={styles.helper}>Last playback error: {playbackError}</Text>
          ) : null}
          <View style={styles.rowActions}>
            <Pressable
              onPress={() => {
                setTestSoundNote(null);
                playTestTone(volume)
                  .then(() => setTestSoundNote(
                    'Test tone played — if you heard it, output is fine and any silence is the track preview/stream.'))
                  .catch((err: unknown) => setTestSoundNote(
                    `Test sound failed: ${err instanceof Error ? err.message : 'unknown error'}`));
              }}
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Test sound"
            >
              <Ionicons name="volume-high" size={18} color={colors.accentText} />
              <Text style={styles.primaryBtnText}>Test sound</Text>
            </Pressable>
          </View>
          {testSoundNote ? <Text style={styles.helper}>{testSoundNote}</Text> : null}
          <Text style={styles.helper}>
            Playback ignores the silent switch. If Test sound is silent,
            check the phone volume and output route (Bluetooth/AirPlay).
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>BACKEND</Text>
          <Text style={styles.helper}>
            Paste your Render URL (or your computer’s LAN address, e.g.
            http://192.168.1.10:8000). No rebuild needed.
          </Text>
          <TextInput
            value={draftUrl}
            onChangeText={setDraftUrl}
            placeholder="https://tunely-henna.vercel.app"
            placeholderTextColor={colors.textMuted}
            style={styles.urlInput}
            autoCapitalize="none" autoCorrect={false}
            keyboardType="url" returnKeyType="done"
            onSubmitEditing={() => void saveUrl()}
          />
          <View style={styles.rowActions}>
            <Pressable onPress={() => void saveUrl()} disabled={saving}
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}>
              {saving
                ? <ActivityIndicator size="small" color={colors.accentText} />
                : <Text style={styles.primaryBtnText}>Save & test</Text>}
            </Pressable>
            {backendUrl ? (
              <Pressable onPress={() => { setDraftUrl(''); void setBackendUrl('').then(() => refreshDiscordStatus()); setSaveNote('Reset to the default Tunely backend.'); }}
                style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>Clear</Text>
              </Pressable>
            ) : null}
          </View>
          {saveNote ? <Text style={styles.saveNote}>{saveNote}</Text> : null}
          {backendUrl !== DEFAULT_BACKEND_URL ? (
            <Text style={styles.helper}>Overriding the built-in default ({DEFAULT_BACKEND_URL}).</Text>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>DISCORD</Text>
          <View style={styles.infoRow}>
            <Ionicons name="logo-discord" size={20} color="#5865F2" />
            <Text style={styles.infoTitle}>Account</Text>
            <Text style={styles.infoValue}>{discordStatusLabel}</Text>
          </View>

          {discordLinked ? (
            <>
              <View style={styles.discordUserRow}>
                {discordUser?.avatarUrl ? (
                  <Image source={{ uri: discordUser.avatarUrl }} style={styles.discordAvatar}
                    accessibilityLabel="Discord avatar" />
                ) : (
                  <View style={styles.discordAvatarFallback}>
                    <Ionicons name="logo-discord" size={20} color="#FFFFFF" />
                  </View>
                )}
                <View style={styles.discordUserMeta}>
                  <Text style={styles.discordUsername}>
                    {discordUser?.displayName ?? discordUser?.username ?? 'Discord account'}
                  </Text>
                  {discordUser?.username ? (
                    <Text style={styles.helper}>@{discordUser.username}</Text>
                  ) : null}
                </View>
              </View>

              <View style={styles.switchRow}>
                <View style={styles.switchCopy}>
                  <Text style={styles.infoTitle}>Rich Presence</Text>
                  <Text style={styles.helper}>
                    Send what you are playing to Discord.
                  </Text>
                </View>
                <Switch
                  value={presenceEnabled}
                  onValueChange={(enabled) => void setPresenceEnabled(enabled)}
                  trackColor={{ true: '#5865F2' }}
                  accessibilityLabel="Discord Rich Presence"
                />
              </View>

              <Pressable onPress={confirmUnlinkDiscord} disabled={unlinkingDiscord}
                style={styles.ghostBtn}
                accessibilityRole="button" accessibilityLabel="Unlink Discord account">
                {unlinkingDiscord
                  ? <ActivityIndicator size="small" color={colors.textSecondary} />
                  : <Text style={styles.ghostBtnText}>Unlink Discord account</Text>}
              </Pressable>
            </>
          ) : discordConfigured === false ? (
            <Text style={styles.helper}>
              Discord linking is not set up on the backend yet. Search,
              playback, and your local library work without it.
            </Text>
          ) : (
            <>
              <Text style={styles.helper}>
                Link Discord to share what you are playing as Rich Presence.
              </Text>
              <Pressable onPress={() => void startDiscordLinking()} disabled={linkingDiscord}
                style={({ pressed }) => [styles.discordBtn, pressed && styles.pressed]}
                accessibilityRole="button" accessibilityLabel="Link Discord account">
                {linkingDiscord ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Ionicons name="logo-discord" size={18} color="#FFFFFF" />
                    <Text style={styles.primaryBtnText}>Link Discord</Text>
                  </>
                )}
              </Pressable>
              {discordLinkState === 'unreachable' && discordError ? (
                <Text style={styles.helper}>{discordError}</Text>
              ) : null}
            </>
          )}

          <Text style={styles.helper}>
            Presence shows via desktop companion app - mobile cannot set Discord RPC directly
          </Text>
        </View>

        <TidalCard />

        <View style={styles.actions}>
          <Pressable onPress={resetLibrary}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}>
            <Ionicons name="refresh-outline" size={18} color={colors.textPrimary} />
            <Text style={styles.actionText}>Clear Library</Text>
          </Pressable>
          <Pressable
            onPress={async () => { clearPlayer(); await signOut(); }}
            style={({ pressed }) => [styles.actionBtn, styles.signOutBtn, pressed && styles.pressed]}>
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
            <Text style={styles.signOutText}>Sign Out</Text>
          </Pressable>
        </View>

        <Text style={styles.version}>Tunely 1.0.0 · Android-first build</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.statCard}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 190, gap: spacing.lg },
  profileCard: {
    marginHorizontal: spacing.lg, backgroundColor: colors.surface,
    borderRadius: radii.glass, padding: spacing.lg, flexDirection: 'row',
    alignItems: 'center', gap: spacing.lg, borderWidth: 1, borderColor: colors.borderSubtle,
  },
  avatar: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: colors.secondary,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '700', color: '#FFFFFF' },
  avatarImage: { width: 64, height: 64, borderRadius: 32 },
  profileMeta: { flex: 1, gap: 3 },
  displayName: { ...typography.title, color: colors.textPrimary },
  handle: { ...typography.caption, color: colors.textSecondary },
  badge: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6,
    marginTop: 4, backgroundColor: colors.surfaceElevated,
    paddingHorizontal: spacing.sm + 2, paddingVertical: 3, borderRadius: radii.pill,
  },
  badgeDot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { ...typography.micro, color: colors.textPrimary },
  statsRow: { flexDirection: 'row', paddingHorizontal: spacing.lg, gap: spacing.sm },
  statCard: {
    flex: 1, backgroundColor: colors.surface, borderRadius: radii.xl,
    paddingVertical: spacing.lg, alignItems: 'center', gap: 2,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  statValue: { ...typography.title, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  statLabel: { ...typography.caption, color: colors.textMuted },
  section: {
    marginHorizontal: spacing.lg, backgroundColor: colors.surface,
    borderRadius: radii.glass, padding: spacing.lg, gap: spacing.md,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  sectionLabel: { ...typography.micro, color: colors.textMuted, letterSpacing: 1 },
  helper: { ...typography.body, color: colors.textSecondary, lineHeight: 19 },
  urlInput: {
    backgroundColor: colors.surfaceElevated, borderRadius: radii.md, borderWidth: 1,
    borderColor: colors.border, paddingHorizontal: spacing.md, paddingVertical: spacing.md,
    color: colors.textPrimary, ...typography.body,
  },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  primaryBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.xl, paddingVertical: spacing.sm + 4,
    borderRadius: radii.pill, backgroundColor: colors.accent, minHeight: 44,
  },
  primaryBtnText: { ...typography.subtitle, color: colors.accentText, fontWeight: '700' },
  ghostBtn: {
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 4,
    borderRadius: radii.pill, alignItems: 'center',
  },
  ghostBtnText: { ...typography.subtitle, color: colors.textSecondary },
  resetText: { ...typography.subtitle, color: colors.danger },
  saveNote: { ...typography.caption, color: colors.accent },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  infoTitle: { ...typography.body, color: colors.textPrimary, flex: 1 },
  infoValue: { ...typography.caption, color: colors.textSecondary, flexShrink: 1, textAlign: 'right' },
  discordBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
    paddingHorizontal: spacing.xl, paddingVertical: spacing.sm + 4,
    borderRadius: radii.pill, backgroundColor: '#5865F2', minHeight: 44,
  },
  discordUserRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  discordAvatar: { width: 44, height: 44, borderRadius: 22 },
  discordAvatarFallback: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: '#5865F2',
    alignItems: 'center', justifyContent: 'center',
  },
  discordUserMeta: { flex: 1, gap: 2 },
  discordUsername: { ...typography.subtitle, color: colors.textPrimary },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  switchCopy: { flex: 1, gap: 2 },
  actions: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  actionBtn: {
    height: 52, borderRadius: radii.xl, backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.borderSubtle, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: spacing.sm,
  },
  actionText: { ...typography.subtitle, color: colors.textPrimary },
  signOutBtn: {
    backgroundColor: 'rgba(255, 94, 126, 0.08)',
    borderColor: 'rgba(255, 94, 126, 0.25)',
  },
  signOutText: { ...typography.subtitle, color: colors.danger },
  version: { ...typography.micro, color: colors.textMuted, textAlign: 'center' },
  pressed: { opacity: 0.82 },
});
