import { Ionicons } from '@expo/vector-icons';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useEffect, useState } from 'react';
import { isApiConfigured, tunelyApi } from '@/services/api';
import { getOAuthConfig } from '@/services/auth';
import { useAuthStore } from '@/stores/useAuthStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

export default function ProfileScreen() {
  const user = useAuthStore((state) => state.user);
  const isDemo = useAuthStore((state) => state.isDemo);
  const signOut = useAuthStore((state) => state.signOut);

  const playlistsCount = useLibraryStore((state) => state.playlists.length);
  const likedCount = useLibraryStore((state) => state.likedTrackIds.length);
  const resetLibrary = useLibraryStore((state) => state.resetLibrary);
  const queueCount = usePlayerStore((state) => state.queue.length);
  const clearPlayer = usePlayerStore((state) => state.clearPlayer);

  const oauthConfigured = getOAuthConfig().isConfigured;
  const [ytLinked, setYtLinked] = useState<boolean | null>(null);
  useEffect(() => {
    if (isApiConfigured) tunelyApi.authStatus().then((s) => setYtLinked(s.linked)).catch(() => setYtLinked(null));
  }, []);

  const initials = (user?.displayName ?? 'T')
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader title="Profile" subtitle="Account, stats, and Phase 1 setup" />

        <View style={styles.profileCard}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials}</Text>
          </View>
          <View style={styles.profileMeta}>
            <Text style={styles.displayName}>{user?.displayName ?? 'Tunely User'}</Text>
            <Text style={styles.handle}>{user?.handle ?? '@tunely'}</Text>
            <View style={styles.badge}>
              <View
                style={[
                  styles.badgeDot,
                  { backgroundColor: isDemo ? colors.warning : colors.accent },
                ]}
              />
              <Text style={styles.badgeText}>{user?.planLabel ?? 'Phase 1'}</Text>
            </View>
          </View>
        </View>

        <View style={styles.statsRow}>
          <StatCard label="Liked" value={String(likedCount)} />
          <StatCard label="Playlists" value={String(playlistsCount)} />
          <StatCard label="In Queue" value={String(queueCount)} />
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionLabel}>CONFIGURATION</Text>
          <InfoRow
            icon="logo-youtube"
            title="YouTube Music (ytmusicapi)"
            value={!isApiConfigured ? 'Backend not set' : ytLinked ? 'Account linked' : 'Search live · not linked'}
          />
          <InfoRow
            icon="shield-checkmark-outline"
            title="OAuth PKCE"
            value={oauthConfigured ? 'Configured' : 'Demo mode'}
          />
          <InfoRow
            icon="lock-closed-outline"
            title="Token Storage"
            value="expo-secure-store"
          />
          <InfoRow
            icon="layers-outline"
            title="Navigation"
            value="Expo Router v58"
          />
          <InfoRow
            icon="musical-note-outline"
            title="Audio Engine"
            value="Phase 2 ready"
          />
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={() => {
              resetLibrary();
            }}
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
          >
            <Ionicons name="refresh-outline" size={18} color={colors.textPrimary} />
            <Text style={styles.actionText}>Reset Demo Library</Text>
          </Pressable>

          <Pressable
            onPress={async () => {
              clearPlayer();
              await signOut();
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              styles.signOutBtn,
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
            <Text style={styles.signOutText}>Sign Out</Text>
          </Pressable>
        </View>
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

function InfoRow({
  icon,
  title,
  value,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  value: string;
}) {
  return (
    <View style={styles.infoRow}>
      <Ionicons name={icon} size={18} color={colors.accent} />
      <Text style={styles.infoTitle}>{title}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    paddingBottom: 120,
    gap: spacing.lg,
  },
  profileCard: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.secondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  profileMeta: {
    flex: 1,
    gap: 3,
  },
  displayName: {
    ...typography.title,
    color: colors.textPrimary,
  },
  handle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 4,
    backgroundColor: colors.surfaceElevated,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 3,
    borderRadius: radii.pill,
  },
  badgeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    ...typography.micro,
    color: colors.textPrimary,
  },
  statsRow: {
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  statCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    paddingVertical: spacing.lg,
    alignItems: 'center',
    gap: 2,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  statValue: {
    ...typography.title,
    color: colors.textPrimary,
    fontVariant: ['tabular-nums'],
  },
  statLabel: {
    ...typography.caption,
    color: colors.textMuted,
  },
  section: {
    marginHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  sectionLabel: {
    ...typography.micro,
    color: colors.textMuted,
    letterSpacing: 1,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  infoTitle: {
    ...typography.body,
    color: colors.textPrimary,
    flex: 1,
  },
  infoValue: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  actions: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  actionBtn: {
    height: 50,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  actionText: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  signOutBtn: {
    backgroundColor: 'rgba(255, 94, 126, 0.08)',
    borderColor: 'rgba(255, 94, 126, 0.25)',
  },
  signOutText: {
    ...typography.subtitle,
    color: colors.danger,
  },
  pressed: {
    opacity: 0.82,
  },
});
