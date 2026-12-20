import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { tunelyApi } from '@/services/api';
import { useAuthStore } from '@/stores/useAuthStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { ENV_BACKEND_URL, useSettingsStore } from '@/stores/useSettingsStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

type LinkState =
  | { kind: 'unknown' }
  | { kind: 'no-backend' }
  | { kind: 'unreachable'; message: string }
  | { kind: 'not-configured' }
  | { kind: 'not-linked' }
  | { kind: 'linking'; userCode: string; verificationUrl: string }
  | { kind: 'linked' };

export default function ProfileScreen() {
  const user = useAuthStore((s) => s.user);
  const isDemo = useAuthStore((s) => s.isDemo);
  const signOut = useAuthStore((s) => s.signOut);
  const playlistsCount = useLibraryStore((s) => s.playlists.length);
  const likedCount = useLibraryStore((s) => s.likedTrackIds.length);
  const resetLibrary = useLibraryStore((s) => s.resetLibrary);
  const queueCount = usePlayerStore((s) => s.queue.length);
  const clearPlayer = usePlayerStore((s) => s.clearPlayer);
  const backendUrl = useSettingsStore((s) => s.backendUrl);
  const setBackendUrl = useSettingsStore((s) => s.setBackendUrl);

  const [draftUrl, setDraftUrl] = useState(backendUrl);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [link, setLink] = useState<LinkState>({ kind: 'unknown' });
  const [refreshing, setRefreshing] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [prevBackendUrl, setPrevBackendUrl] = useState(backendUrl);
  if (prevBackendUrl !== backendUrl) {
    setPrevBackendUrl(backendUrl);
    setDraftUrl(backendUrl);
  }
  useEffect(() => () => { if (pollTimer.current) clearInterval(pollTimer.current); }, []);

  const checkStatus = useCallback(async () => {
    if (!backendUrl) return;
    try {
      const status = await tunelyApi.authStatus();
      if (!status.authConfigured) setLink({ kind: 'not-configured' });
      else setLink(status.linked ? { kind: 'linked' } : { kind: 'not-linked' });
    } catch (err) {
      setLink({ kind: 'unreachable', message: err instanceof Error ? err.message : 'Unreachable' });
    }
  }, [backendUrl]);

  useEffect(() => { const t = setTimeout(() => void checkStatus(), 0); return () => clearTimeout(t); }, [checkStatus]);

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
          setSaveNote('Cleared — demo mode.');
        }
      } catch (err) {
        setSaveNote(err instanceof Error ? err.message : 'Saved, but backend not reachable yet.');
      } finally {
        setSaving(false);
        void checkStatus();
      }
    }, 50);
  };

  const startLinking = async () => {
    try {
      const { userCode, verificationUrl, interval } = await tunelyApi.startLinking();
      setLink({ kind: 'linking', userCode, verificationUrl });
      if (pollTimer.current) clearInterval(pollTimer.current);
      pollTimer.current = setInterval(async () => {
        try {
          const res = await tunelyApi.pollLinking();
          if (res.linked) {
            if (pollTimer.current) clearInterval(pollTimer.current);
            setLink({ kind: 'linked' });
            Alert.alert('YouTube linked', 'Your playlists and liked songs are in Library.');
          }
        } catch { /* keep polling until user cancels */ }
      }, Math.max(3, interval) * 1000);
    } catch (err) {
      Alert.alert('Linking unavailable', err instanceof Error ? err.message : 'Try again later.');
      void checkStatus();
    }
  };

  const cancelLinking = () => {
    if (pollTimer.current) clearInterval(pollTimer.current);
    setLink({ kind: 'not-linked' });
  };

  const unlink = async () => {
    try { await tunelyApi.unlink(); } catch { /* still reflect locally */ }
    setLink({ kind: 'not-linked' });
  };

  const initials = (user?.displayName ?? 'T').split(' ')
    .map((part) => part[0]).join('').slice(0, 2).toUpperCase();

  const effectiveLink: LinkState = backendUrl ? link : { kind: 'no-backend' };
  const linkLabel: Record<LinkState['kind'], string> = {
    unknown: 'Checking…',
    'no-backend': 'Add a backend URL below',
    unreachable: 'Backend unreachable',
    'not-configured': 'Search live · Google linking not set up on server',
    'not-linked': 'Search live · account not linked',
    linking: 'Waiting for approval…',
    linked: 'Account linked ✓',
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing}
            onRefresh={async () => { setRefreshing(true); await checkStatus(); setRefreshing(false); }}
            tintColor={colors.accent} colors={[colors.accent]} />
        }>
        <ScreenHeader title="Profile" subtitle="Account, backend, and YouTube linking" />

        <View style={styles.profileCard}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{initials}</Text></View>
          <View style={styles.profileMeta}>
            <Text style={styles.displayName}>{user?.displayName ?? 'Tunely User'}</Text>
            <Text style={styles.handle}>{user?.handle ?? '@tunely'}</Text>
            <View style={styles.badge}>
              <View style={[styles.badgeDot,
                { backgroundColor: isDemo ? colors.warning : colors.accent }]} />
              <Text style={styles.badgeText}>{user?.planLabel ?? 'Tunely'}</Text>
            </View>
          </View>
        </View>

        <View style={styles.statsRow}>
          <StatCard label="Liked" value={String(likedCount)} />
          <StatCard label="Playlists" value={String(playlistsCount)} />
          <StatCard label="In Queue" value={String(queueCount)} />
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
            placeholder="https://tunely-backend.onrender.com"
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
              <Pressable onPress={() => { setDraftUrl(''); void setBackendUrl(''); setSaveNote('Cleared — demo mode.'); }}
                style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>Clear</Text>
              </Pressable>
            ) : null}
          </View>
          {saveNote ? <Text style={styles.saveNote}>{saveNote}</Text> : null}
          {ENV_BACKEND_URL && backendUrl !== ENV_BACKEND_URL ? (
            <Text style={styles.helper}>Overriding the built-in default ({ENV_BACKEND_URL}).</Text>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>YOUTUBE MUSIC</Text>
          <View style={styles.infoRow}>
            <Ionicons name="logo-youtube" size={20} color={colors.danger} />
            <Text style={styles.infoTitle}>Account</Text>
            <Text style={styles.infoValue}>{linkLabel[effectiveLink.kind]}</Text>
          </View>

          {effectiveLink.kind === 'linking' ? (
            <View style={styles.linkBox}>
              <Text style={styles.helper}>
                Open the link, sign in with Google, and enter this code:
              </Text>
              <Text selectable style={styles.userCode}>{effectiveLink.userCode}</Text>
              <Pressable onPress={() => void Linking.openURL(effectiveLink.verificationUrl)}
                style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}>
                <Text style={styles.primaryBtnText}>Open Google sign-in</Text>
              </Pressable>
              <Pressable onPress={cancelLinking} style={styles.ghostBtn}>
                <Text style={styles.ghostBtnText}>Cancel</Text>
              </Pressable>
            </View>
          ) : effectiveLink.kind === 'linked' ? (
            <Pressable onPress={() => void unlink()} style={styles.ghostBtn}>
              <Text style={styles.ghostBtnText}>Unlink YouTube account</Text>
            </Pressable>
          ) : effectiveLink.kind === 'not-linked' ? (
            <Pressable onPress={() => void startLinking()}
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}>
              <Ionicons name="link-outline" size={18} color={colors.accentText} />
              <Text style={styles.primaryBtnText}>Link YouTube account</Text>
            </Pressable>
          ) : effectiveLink.kind === 'unreachable' ? (
            <Text style={styles.helper}>{effectiveLink.message}</Text>
          ) : effectiveLink.kind === 'not-configured' ? (
            <Text style={styles.helper}>
              Search works. To link accounts, add GOOGLE_CLIENT_ID and
              GOOGLE_CLIENT_SECRET to the backend (see backend/README.md).
            </Text>
          ) : null}
        </View>

        <View style={styles.actions}>
          <Pressable onPress={resetLibrary}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}>
            <Ionicons name="refresh-outline" size={18} color={colors.textPrimary} />
            <Text style={styles.actionText}>Reset Demo Library</Text>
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
  content: { paddingBottom: 120, gap: spacing.lg },
  profileCard: {
    marginHorizontal: spacing.lg, backgroundColor: colors.surface,
    borderRadius: radii.xl, padding: spacing.lg, flexDirection: 'row',
    alignItems: 'center', gap: spacing.lg, borderWidth: 1, borderColor: colors.borderSubtle,
  },
  avatar: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: colors.secondary,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '700', color: '#FFFFFF' },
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
    flex: 1, backgroundColor: colors.surface, borderRadius: radii.lg,
    paddingVertical: spacing.lg, alignItems: 'center', gap: 2,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  statValue: { ...typography.title, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  statLabel: { ...typography.caption, color: colors.textMuted },
  section: {
    marginHorizontal: spacing.lg, backgroundColor: colors.surface,
    borderRadius: radii.xl, padding: spacing.lg, gap: spacing.md,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  sectionLabel: { ...typography.micro, color: colors.textMuted, letterSpacing: 1 },
  helper: { ...typography.body, color: colors.textSecondary, lineHeight: 19 },
  urlInput: {
    backgroundColor: colors.surfaceElevated, borderRadius: radii.md, borderWidth: 1,
    borderColor: colors.border, paddingHorizontal: spacing.md, paddingVertical: spacing.md,
    color: colors.textPrimary, ...typography.body,
  },
  rowActions: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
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
  saveNote: { ...typography.caption, color: colors.accent },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  infoTitle: { ...typography.body, color: colors.textPrimary, flex: 1 },
  infoValue: { ...typography.caption, color: colors.textSecondary, flexShrink: 1, textAlign: 'right' },
  linkBox: { gap: spacing.md, alignItems: 'stretch' },
  userCode: {
    fontSize: 28, fontWeight: '800', letterSpacing: 3, color: colors.textPrimary,
    textAlign: 'center', paddingVertical: spacing.sm,
    backgroundColor: colors.surfaceElevated, borderRadius: radii.md, overflow: 'hidden',
  },
  actions: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  actionBtn: {
    height: 50, borderRadius: radii.lg, backgroundColor: colors.surfaceElevated,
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
