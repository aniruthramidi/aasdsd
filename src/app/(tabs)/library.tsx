import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TrackRow } from '@/components/TrackRow';
import { TRACK_BY_ID } from '@/data/catalog';
import { isApiConfigured, tunelyApi } from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Playlist, Track } from '@/types/music';

type FilterTab = 'playlists' | 'liked';

export default function LibraryScreen() {
  const playlists = useLibraryStore((state) => state.playlists);
  const likedTrackIds = useLibraryStore((state) => state.likedTrackIds);
  const createPlaylist = useLibraryStore((state) => state.createPlaylist);

  const [tab, setTab] = useState<FilterTab>('playlists');
  const [remotePlaylists, setRemotePlaylists] = useState<Playlist[] | null>(null);
  const [remoteLiked, setRemoteLiked] = useState<Track[] | null>(null);

  // Linked YouTube library from the backend when available; demo otherwise.
  useEffect(() => {
    if (!isApiConfigured) return;
    tunelyApi.libraryPlaylists().then(setRemotePlaylists).catch(() => setRemotePlaylists(null));
    tunelyApi.likedSongs().then(setRemoteLiked).catch(() => setRemoteLiked(null));
  }, []);
  const shownPlaylists = remotePlaylists ?? playlists;
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');

  const likedTracks = useMemo(
    () =>
      likedTrackIds
        .map((id) => TRACK_BY_ID[id])
        .filter((track): track is Track => Boolean(track)),
    [likedTrackIds],
  );

  const handleCreatePlaylist = () => {
    if (isApiConfigured && remotePlaylists) {
      tunelyApi.createPlaylist(draftTitle.trim() || 'Untitled Playlist', draftDescription)
        .then(() => tunelyApi.libraryPlaylists()).then(setRemotePlaylists).catch(() => {});
    }
    const created = createPlaylist(draftTitle, draftDescription);
    setDraftTitle('');
    setDraftDescription('');
    setComposerOpen(false);
    router.push({ pathname: '/playlist/[id]', params: { id: created.id } });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScreenHeader
        title="Library"
        subtitle={`${shownPlaylists.length} playlists · ${(remoteLiked ?? likedTracks).length} liked${remotePlaylists ? ' · YouTube' : ''}`}
        rightSlot={
          <Pressable
            onPress={() => setComposerOpen(true)}
            style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Create playlist"
          >
            <Ionicons name="add" size={22} color={colors.accentText} />
          </Pressable>
        }
      />

      <View style={styles.segmented}>
        <Pressable
          onPress={() => setTab('playlists')}
          style={[styles.segmentBtn, tab === 'playlists' && styles.segmentActive]}
        >
          <Text
            style={[
              styles.segmentText,
              tab === 'playlists' && styles.segmentTextActive,
            ]}
          >
            Playlists ({shownPlaylists.length})
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setTab('liked')}
          style={[styles.segmentBtn, tab === 'liked' && styles.segmentActive]}
        >
          <Text
            style={[
              styles.segmentText,
              tab === 'liked' && styles.segmentTextActive,
            ]}
          >
            Liked ({(remoteLiked ?? likedTracks).length})
          </Text>
        </Pressable>
      </View>

      {tab === 'playlists' ? (
        <FlashList
          data={shownPlaylists}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <PlaylistRow
              playlist={item}
              onPress={() =>
                router.push({ pathname: '/playlist/[id]', params: { id: item.id } })
              }
            />
          )}
        />
      ) : (
        <FlashList
          data={remoteLiked ?? likedTracks}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <TrackRow track={item} contextQueue={remoteLiked ?? likedTracks} />
          )}
          ListEmptyComponent={
            <EmptyState
              icon="heart-outline"
              title="No liked tracks yet"
              description="Tap the heart icon on any track to save it here."
            />
          }
        />
      )}

      <Modal
        visible={composerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setComposerOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Playlist</Text>
            <Text style={styles.modalSubtitle}>
              Give your playlist a name to start building it.
            </Text>

            <TextInput
              value={draftTitle}
              onChangeText={setDraftTitle}
              placeholder="Playlist title"
              placeholderTextColor={colors.textMuted}
              style={styles.modalInput}
              autoFocus
            />

            <TextInput
              value={draftDescription}
              onChangeText={setDraftDescription}
              placeholder="Description (optional)"
              placeholderTextColor={colors.textMuted}
              style={[styles.modalInput, styles.modalTextarea]}
              multiline
            />

            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setComposerOpen(false)}
                style={styles.modalCancel}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleCreatePlaylist}
                style={({ pressed }) => [styles.modalConfirm, pressed && styles.pressed]}
              >
                <Text style={styles.modalConfirmText}>Create</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function PlaylistRow({
  playlist,
  onPress,
}: {
  playlist: Playlist;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.playlistRow, pressed && styles.rowPressed]}
    >
      <ArtworkTile artwork={playlist.artwork} size={58} borderRadius={12} showRing={false} />
      <View style={styles.playlistMeta}>
        <Text numberOfLines={1} style={styles.playlistTitle}>
          {playlist.title}
        </Text>
        <Text numberOfLines={1} style={styles.playlistSubtitle}>
          {playlist.trackIds.length} tracks · {playlist.updatedLabel}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  addButton: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmented: {
    flexDirection: 'row',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    padding: 4,
    backgroundColor: colors.surface,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    alignItems: 'center',
  },
  segmentActive: {
    backgroundColor: colors.surfaceElevated,
  },
  segmentText: {
    ...typography.caption,
    fontSize: 13,
    fontWeight: '600',
    color: colors.textMuted,
  },
  segmentTextActive: {
    color: colors.textPrimary,
  },
  listContent: {
    paddingBottom: 112,
  },
  playlistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    gap: spacing.md,
  },
  rowPressed: {
    backgroundColor: colors.surfacePressed,
  },
  playlistMeta: {
    flex: 1,
    gap: 3,
  },
  playlistTitle: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  playlistSubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  modalCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radii.xl,
    padding: spacing.xl,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
  },
  modalTitle: {
    ...typography.title,
    color: colors.textPrimary,
  },
  modalSubtitle: {
    ...typography.body,
    color: colors.textSecondary,
    marginTop: -spacing.xs,
  },
  modalInput: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    color: colors.textPrimary,
    ...typography.body,
  },
  modalTextarea: {
    minHeight: 76,
    textAlignVertical: 'top',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  modalCancel: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.pill,
  },
  modalCancelText: {
    ...typography.subtitle,
    color: colors.textSecondary,
  },
  modalConfirm: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm + 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  modalConfirmText: {
    ...typography.subtitle,
    color: colors.accentText,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.85,
  },
});
