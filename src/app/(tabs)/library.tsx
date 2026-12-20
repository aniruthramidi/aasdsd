import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Modal, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArtworkTile } from '@/components/ArtworkTile';
import { EmptyState } from '@/components/EmptyState';
import { SkeletonRows } from '@/components/Skeleton';
import { TrackRow } from '@/components/TrackRow';
import { tunelyApi } from '@/services/api';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useBackendUrl } from '@/stores/useSettingsStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Album, Playlist, Track } from '@/types/music';

type FilterTab = 'playlists' | 'albums' | 'liked';

export default function LibraryScreen() {
  const backendUrl = useBackendUrl();
  const playlists = useLibraryStore((s) => s.playlists);
  const likedTrackIds = useLibraryStore((s) => s.likedTrackIds);
  const remoteTracksById = useLibraryStore((s) => s.remoteTracksById);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const cacheRemotePlaylists = useLibraryStore((s) => s.cacheRemotePlaylists);
  const cacheRemoteTracks = useLibraryStore((s) => s.cacheRemoteTracks);

  const [tab, setTab] = useState<FilterTab>('playlists');
  const [remotePlaylists, setRemotePlaylists] = useState<Playlist[] | null>(null);
  const [remoteLiked, setRemoteLiked] = useState<Track[] | null>(null);
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [albumsAreLibrary, setAlbumsAreLibrary] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDescription, setDraftDescription] = useState('');

  const loadRemote = useCallback(async () => {
    if (!backendUrl) return;
    try {
      const status = await tunelyApi.authStatus();
      if (!status.linked) {
        setRemotePlaylists(null); setRemoteLiked(null);
        setNotice('YouTube account not linked yet — showing real featured albums and playlists you create here. Link it in Profile for your own library.');
        const featured = await tunelyApi.featuredAlbums(20).catch(() => []);
        setAlbums(featured); setAlbumsAreLibrary(false);
        return;
      }
      const [pls, liked, libraryAlbums] = await Promise.all([
        tunelyApi.libraryPlaylists(), tunelyApi.likedSongs(),
        tunelyApi.libraryAlbums().catch(() => [] as Album[]),
      ]);
      setRemotePlaylists(pls); setRemoteLiked(liked); setNotice(null);
      setAlbums(libraryAlbums); setAlbumsAreLibrary(true);
      cacheRemotePlaylists(pls); cacheRemoteTracks(liked);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not load your YouTube library.');
    }
  }, [backendUrl, cacheRemotePlaylists, cacheRemoteTracks]);

  useEffect(() => { const t = setTimeout(() => void loadRemote(), 0); return () => clearTimeout(t); }, [loadRemote]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true); await loadRemote(); setRefreshing(false);
  }, [loadRemote]);

  const localPlaylists = playlists.filter((pl) => !pl.isSystem);
  const shownPlaylists = remotePlaylists ?? localPlaylists;
  const loading = Boolean(backendUrl && !remotePlaylists && !notice);
  const likedTracks = useMemo(
    () => likedTrackIds
      .map((id) => remoteTracksById[id])
      .filter((t): t is Track => Boolean(t)),
    [likedTrackIds, remoteTracksById],
  );
  const shownLiked = remoteLiked ?? likedTracks;

  const handleCreatePlaylist = async () => {
    const title = draftTitle.trim() || 'Untitled Playlist';
    setCreating(true);
    try {
      if (remotePlaylists) {
        const { id } = await tunelyApi.createPlaylist(title, draftDescription);
        await loadRemote();
        setComposerOpen(false); setDraftTitle(''); setDraftDescription('');
        router.push({ pathname: '/playlist/[id]', params: { id } });
      } else {
        const created = createPlaylist(title, draftDescription);
        setComposerOpen(false); setDraftTitle(''); setDraftDescription('');
        router.push({ pathname: '/playlist/[id]', params: { id: created.id } });
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not create playlist.');
      setComposerOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const refreshControl = (
    <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
      tintColor={colors.accent} colors={[colors.accent]} />
  );

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.banner}>
        <View style={styles.bannerCopy}>
          <Text style={styles.bannerTitle}>Library</Text>
          <Text numberOfLines={1} style={styles.bannerSubtitle}>
            {`${shownPlaylists.length} playlists · ${shownLiked.length} liked${remotePlaylists ? ' · YouTube' : ' · On device'}`}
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

      <View style={styles.segmented}>
        {(['playlists', 'albums', 'liked'] as FilterTab[]).map((key) => (
          <Pressable key={key} onPress={() => setTab(key)}
            style={[styles.segmentBtn, tab === key && styles.segmentActive]}>
            <Text style={[styles.segmentText, tab === key && styles.segmentTextActive]}>
              {key === 'playlists'
                ? `Playlists (${shownPlaylists.length})`
                : key === 'albums'
                  ? `Albums (${albums?.length ?? 0})`
                  : `Liked (${shownLiked.length})`}
            </Text>
          </Pressable>
        ))}
      </View>

      {notice ? (
        <Pressable onPress={() => router.push('/(tabs)/profile')} style={styles.notice}>
          <Ionicons name="information-circle-outline" size={18} color={colors.warning} />
          <Text style={styles.noticeText}>{notice}</Text>
          <Text style={styles.noticeAction}>Open</Text>
        </Pressable>
      ) : null}

      {loading && !remotePlaylists && backendUrl ? (
        <SkeletonRows count={6} />
      ) : tab === 'albums' ? (
        <FlashList
          data={albums ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          ListHeaderComponent={
            albums && albums.length > 0 ? (
              <Text style={styles.albumsHint}>
                {albumsAreLibrary
                  ? 'Albums in your linked YouTube library'
                  : 'Real featured albums from YouTube Music'}
              </Text>
            ) : null
          }
          renderItem={({ item }) => (
            <AlbumRow album={item}
              onPress={() => router.push({ pathname: '/album/[id]', params: { id: item.id } })} />
          )}
          ListEmptyComponent={
            albums === null && backendUrl ? (
              <SkeletonRows count={6} />
            ) : (
              <EmptyState icon="disc-outline" title="No albums yet"
                description="Link your YouTube account in Profile, or search for an album." />
            )
          }
        />
      ) : tab === 'playlists' ? (
        <FlashList
          data={shownPlaylists}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          renderItem={({ item }) => (
            <PlaylistRow playlist={item}
              onPress={() => router.push({ pathname: '/playlist/[id]', params: { id: item.id } })} />
          )}
          ListEmptyComponent={
            <EmptyState icon="albums-outline" title="No playlists yet"
              description="Create your first playlist with the + button."
              actionLabel="Create playlist" onAction={() => setComposerOpen(true)} />
          }
        />
      ) : (
        <FlashList
          data={shownLiked}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          renderItem={({ item }) => <TrackRow track={item} contextQueue={shownLiked} />}
          ListEmptyComponent={
            <EmptyState icon="heart-outline" title="No liked tracks yet"
              description="Tap the heart icon on any track to save it here." />
          }
        />
      )}

      <Modal visible={composerOpen} transparent animationType="fade"
        onRequestClose={() => setComposerOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Playlist</Text>
            <Text style={styles.modalSubtitle}>
              {remotePlaylists ? 'Created on your linked YouTube account.' : 'Created on this device.'}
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
              <Pressable onPress={() => void handleCreatePlaylist()} disabled={creating}
                style={({ pressed }) => [styles.modalConfirm, pressed && styles.pressed]}>
                {creating
                  ? <ActivityIndicator size="small" color={colors.accentText} />
                  : <Text style={styles.modalConfirmText}>Create</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function AlbumRow({ album, onPress }: { album: Album; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.playlistRow, pressed && styles.rowPressed]}
      accessibilityRole="button" accessibilityLabel={`Open album ${album.title}`}>
      <ArtworkTile
        artwork={{ primary: '#163A3E', secondary: '#0A84FF', glow: '#536DFE', icon: 'disc' }}
        size={58} borderRadius={12} showRing={false} thumbnailUrl={album.thumbnailUrl} />
      <View style={styles.playlistMeta}>
        <Text numberOfLines={1} style={styles.playlistTitle}>{album.title}</Text>
        <Text numberOfLines={1} style={styles.playlistSubtitle}>
          {album.artist}{album.year ? ` · ${album.year}` : ''}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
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
          {playlist.trackCount ?? playlist.trackIds.length} tracks · {playlist.updatedLabel}
        </Text>
      </View>
      {playlist.source === 'youtube'
        ? <Ionicons name="logo-youtube" size={16} color={colors.danger} /> : null}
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
  segmented: {
    flexDirection: 'row', marginHorizontal: spacing.xl, marginBottom: spacing.md,
    padding: 4, backgroundColor: colors.surface, borderRadius: radii.pill,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  segmentBtn: { flex: 1, paddingVertical: spacing.sm, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { backgroundColor: colors.surfaceElevated },
  segmentText: { ...typography.caption, fontSize: 13, fontWeight: '600', color: colors.textMuted, textAlign: 'center' },
  segmentTextActive: { color: colors.textPrimary },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    marginHorizontal: spacing.xl, marginBottom: spacing.md, padding: spacing.md,
    backgroundColor: 'rgba(255, 181, 71, 0.08)', borderRadius: radii.md,
    borderWidth: 1, borderColor: 'rgba(255, 181, 71, 0.25)',
  },
  noticeText: { ...typography.caption, color: colors.textSecondary, flex: 1, lineHeight: 17 },
  noticeAction: { ...typography.caption, color: colors.accent, fontWeight: '700' },
  listContent: { paddingBottom: 190 },
  albumsHint: {
    ...typography.caption, color: colors.textMuted,
    paddingHorizontal: spacing.xl, paddingBottom: spacing.sm,
  },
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
    backgroundColor: colors.surfaceElevated, borderRadius: radii.xl, padding: spacing.xl,
    borderWidth: 1, borderColor: colors.border, gap: spacing.md,
  },
  modalTitle: { ...typography.title, color: colors.textPrimary },
  modalSubtitle: { ...typography.body, color: colors.textSecondary, marginTop: -spacing.xs },
  modalInput: {
    backgroundColor: colors.surface, borderRadius: radii.md, borderWidth: 1,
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
  pressed: { opacity: 0.85 },
});
