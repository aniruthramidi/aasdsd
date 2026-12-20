import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  Modal, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { TrackRow } from '@/components/TrackRow';
import { WrappedCard } from '@/components/WrappedCard';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Playlist, Track } from '@/types/music';

type FilterTab = 'playlists' | 'liked' | 'ai' | 'free';

/**
 * Local-only library: playlists and likes created in Tunely and saved
 * on this device. There is no YouTube account linking, so nothing here
 * is fetched from (or synced to) a YouTube library.
 */
export default function LibraryScreen() {
  const playlists = useLibraryStore((s) => s.playlists);
  const likedTrackIds = useLibraryStore((s) => s.likedTrackIds);
  const generatedTrackIds = useLibraryStore((s) => s.generatedTrackIds);
  const freeTrackIds = useLibraryStore((s) => s.freeTrackIds);
  const remoteTracksById = useLibraryStore((s) => s.remoteTracksById);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);

  const [tab, setTab] = useState<FilterTab>('playlists');
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');

  const localPlaylists = playlists.filter((pl) => !pl.isSystem);
  const likedTracks = useMemo(
    () => likedTrackIds
      .map((id) => remoteTracksById[id])
      .filter((t): t is Track => Boolean(t)),
    [likedTrackIds, remoteTracksById],
  );
  const generatedTracks = useMemo(
    () => generatedTrackIds
      .map((id) => remoteTracksById[id])
      .filter((t): t is Track => Boolean(t)),
    [generatedTrackIds, remoteTracksById],
  );
  const freeTracks = useMemo(
    () => freeTrackIds
      .map((id) => remoteTracksById[id])
      .filter((t): t is Track => Boolean(t)),
    [freeTrackIds, remoteTracksById],
  );

  const handleCreatePlaylist = () => {
    const created = createPlaylist(draftTitle.trim() || 'Untitled Playlist', draftDescription);
    setComposerOpen(false); setDraftTitle(''); setDraftDescription('');
    router.push({ pathname: '/playlist/[id]', params: { id: created.id } });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.banner}>
        <View style={styles.bannerCopy}>
          <Text style={styles.bannerTitle}>Library</Text>
          <Text numberOfLines={1} style={styles.bannerSubtitle}>
            {`${localPlaylists.length} playlists · ${likedTracks.length} liked · ${generatedTracks.length} AI · ${freeTracks.length} free · On this device`}
          </Text>
        </View>
        <View style={styles.bannerActions}>
          <Pressable onPress={() => setComposerOpen(true)}
            style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
            android_ripple={{ color: colors.accentMuted, borderless: true }}
            accessibilityRole="button" accessibilityLabel="Create playlist">
            <Ionicons name="add" size={22} color={colors.accentText} />
          </Pressable>
          <Pressable onPress={() => router.push('/(tabs)/profile')}
            style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
            accessibilityRole="button" accessibilityLabel="Profile, Aniruth Reddy">
            <Text style={styles.avatarText}>AR</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.wrappedWrap}><WrappedCard /></View>

      <Pressable onPress={() => router.push('/create-ai-song')}
        style={({ pressed }) => [styles.createAiCard, pressed && styles.pressed]}
        android_ripple={{ color: colors.surfacePressed }}
        accessibilityRole="button" accessibilityLabel="Create AI Song">
        <View style={styles.createAiIcon}>
          <Ionicons name="sparkles" size={22} color="#fff" />
        </View>
        <View style={styles.createAiCopy}>
          <Text style={styles.createAiTitle}>Create AI Song</Text>
          <Text numberOfLines={1} style={styles.createAiSubtitle}>
            Describe a song and generate it with AI
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Pressable>

      <Pressable onPress={() => router.push('/free-music')}
        style={({ pressed }) => [styles.createAiCard, pressed && styles.pressed]}
        android_ripple={{ color: colors.surfacePressed }}
        accessibilityRole="button" accessibilityLabel="Free Music">
        <View style={[styles.createAiIcon, styles.freeMusicIcon]}>
          <Ionicons name="leaf" size={22} color="#fff" />
        </View>
        <View style={styles.createAiCopy}>
          <Text style={styles.createAiTitle}>Free Music</Text>
          <Text numberOfLines={1} style={styles.createAiSubtitle}>
            Full songs · Creative Commons & public domain
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Pressable>

      <View style={styles.segmented}>
        {(['playlists', 'liked', 'ai', 'free'] as FilterTab[]).map((key) => (
          <Pressable key={key} onPress={() => setTab(key)}
            style={[styles.segmentBtn, tab === key && styles.segmentActive]}>
            <Text style={[styles.segmentText, tab === key && styles.segmentTextActive]}>
              {key === 'playlists'
                ? `Playlists (${localPlaylists.length})`
                : key === 'liked'
                  ? `Liked (${likedTracks.length})`
                  : key === 'ai'
                    ? `AI (${generatedTracks.length})`
                    : `Free (${freeTracks.length})`}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.localHint}>
        Playlists and likes are saved on this device only.
      </Text>

      {tab === 'playlists' ? (
        <FlashList
          data={localPlaylists}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <PlaylistRow playlist={item}
              onPress={() => router.push({ pathname: '/playlist/[id]', params: { id: item.id } })} />
          )}
          ListEmptyComponent={
            <EmptyState icon="albums-outline" title="No playlists yet"
              description="Create your first playlist with the + button. It stays on this device."
              actionLabel="Create playlist" onAction={() => setComposerOpen(true)} />
          }
        />
      ) : tab === 'liked' ? (
        <FlashList
          data={likedTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => <TrackRow track={item} contextQueue={likedTracks} />}
          ListEmptyComponent={
            <EmptyState icon="heart-outline" title="No liked tracks yet"
              description="Tap the heart icon on any track to save it here, on this device." />
          }
        />
      ) : tab === 'ai' ? (
        <FlashList
          data={generatedTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => <TrackRow track={item} contextQueue={generatedTracks} />}
          ListEmptyComponent={
            <EmptyState icon="sparkles-outline" title="No AI songs yet"
              description="Generate a song and save it here, on this device."
              actionLabel="Create AI Song" onAction={() => router.push('/create-ai-song')} />
          }
        />
      ) : (
        <FlashList
          data={freeTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => <TrackRow track={item} contextQueue={freeTracks} />}
          ListEmptyComponent={
            <EmptyState icon="leaf-outline" title="No free songs saved yet"
              description="Save Creative Commons / public-domain songs from Free Music; licence and attribution stay with each track."
              actionLabel="Browse Free Music" onAction={() => router.push('/free-music')} />
          }
        />
      )}

      <Modal visible={composerOpen} transparent animationType="fade"
        onRequestClose={() => setComposerOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Playlist</Text>
            <Text style={styles.modalSubtitle}>
              Created and saved on this device.
            </Text>
            <TextInput value={draftTitle} onChangeText={setDraftTitle}
              placeholder="Playlist title" placeholderTextColor={colors.textMuted}
              style={styles.modalInput} autoFocus returnKeyType="next" />
            <TextInput value={draftDescription} onChangeText={setDraftDescription}
              placeholder="Description (optional)" placeholderTextColor={colors.textMuted}
              style={[styles.modalInput, styles.modalTextarea]} multiline />
            <View style={styles.modalActions}>
              <Pressable onPress={() => setComposerOpen(false)} style={styles.modalCancel}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable onPress={handleCreatePlaylist}
                style={({ pressed }) => [styles.modalConfirm, pressed && styles.pressed]}>
                <Text style={styles.modalConfirmText}>Create</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function PlaylistRow({ playlist, onPress }: { playlist: Playlist; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.playlistRow, pressed && styles.rowPressed]}
      accessibilityRole="button" accessibilityLabel={`Open playlist ${playlist.title}`}>
      <ArtworkTile artwork={playlist.artwork} size={58} borderRadius={12}
        showRing={false} thumbnailUrl={playlist.thumbnailUrl} />
      <View style={styles.playlistMeta}>
        <Text numberOfLines={1} style={styles.playlistTitle}>{playlist.title}</Text>
        <Text numberOfLines={1} style={styles.playlistSubtitle}>
          {playlist.trackIds.length} tracks · {playlist.updatedLabel}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  banner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  bannerCopy: { flex: 1, gap: 2 },
  bannerTitle: { fontSize: 40, lineHeight: 46, fontWeight: '800', letterSpacing: -1, color: '#fff' },
  bannerSubtitle: { ...typography.body, color: colors.textSecondary },
  bannerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  avatar: {
    width: 46, height: 46, borderRadius: 23,
    backgroundColor: '#3A3A4A', borderWidth: 2, borderColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  addButton: {
    width: 38, height: 38, borderRadius: radii.pill, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  createAiCard: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginHorizontal: spacing.xl, marginBottom: spacing.md,
    padding: spacing.lg, borderRadius: radii.glass,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderSubtle,
  },
  freeMusicIcon: { backgroundColor: '#1DB954' },
  createAiIcon: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: colors.secondary,
    alignItems: 'center', justifyContent: 'center',
  },
  createAiCopy: { flex: 1, gap: 2 },
  createAiTitle: { ...typography.subtitle, color: colors.textPrimary },
  createAiSubtitle: { ...typography.caption, color: colors.textSecondary },
  segmented: {
    flexDirection: 'row', marginHorizontal: spacing.xl, marginBottom: spacing.md,
    padding: 4, backgroundColor: colors.surface, borderRadius: radii.pill,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  segmentBtn: { flex: 1, paddingVertical: spacing.sm, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: colors.surfaceElevated },
  segmentText: { ...typography.caption, fontSize: 13, fontWeight: '600', color: colors.textMuted, textAlign: 'center' },
  segmentTextActive: { color: colors.textPrimary },
  localHint: {
    ...typography.caption, color: colors.textMuted,
    paddingHorizontal: spacing.xl, paddingBottom: spacing.sm,
  },
  listContent: { paddingBottom: 190 },
  playlistRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: spacing.xl, paddingVertical: spacing.sm + 2, gap: spacing.md,
  },
  rowPressed: { backgroundColor: colors.surfacePressed },
  playlistMeta: { flex: 1, gap: 3 },
  playlistTitle: { ...typography.subtitle, color: colors.textPrimary },
  playlistSubtitle: { ...typography.caption, color: colors.textSecondary },
  modalOverlay: {
    flex: 1, backgroundColor: colors.overlay, justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  modalCard: {
    backgroundColor: 'rgba(28,36,31,0.96)', borderRadius: radii.glass, padding: spacing.xl,
    borderWidth: 1, borderColor: colors.border, gap: spacing.md,
  },
  modalTitle: { ...typography.title, color: colors.textPrimary },
  modalSubtitle: { ...typography.body, color: colors.textSecondary, marginTop: -spacing.xs },
  modalInput: {
    backgroundColor: colors.surface, borderRadius: radii.lg, borderWidth: 1,
    borderColor: colors.border, paddingHorizontal: spacing.md,
    paddingVertical: spacing.md, color: colors.textPrimary, ...typography.body,
  },
  modalTextarea: { minHeight: 76, textAlignVertical: 'top' },
  modalActions: {
    flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.xs,
  },
  modalCancel: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 2, borderRadius: radii.pill },
  modalCancelText: { ...typography.subtitle, color: colors.textSecondary },
  modalConfirm: {
    paddingHorizontal: spacing.xl, paddingVertical: spacing.sm + 2,
    borderRadius: radii.pill, backgroundColor: colors.accent,
    minWidth: 96, alignItems: 'center',
  },
  modalConfirmText: { ...typography.subtitle, color: colors.accentText, fontWeight: '700' },
  wrappedWrap: { marginBottom: spacing.md, marginHorizontal: spacing.md },
  pressed: { opacity: 0.85 },
});
