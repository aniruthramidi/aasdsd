import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArtworkTile } from '@/components/ArtworkTile';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Playlist } from '@/types/music';

interface PlaylistCardProps {
  playlist: Playlist;
  width?: number;
  onPress: () => void;
}

export function PlaylistCard({ playlist, width = 152, onPress }: PlaylistCardProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        { width },
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={`Open playlist ${playlist.title}`}
    >
      <ArtworkTile artwork={playlist.artwork} size={width} borderRadius={radii.lg} thumbnailUrl={playlist.thumbnailUrl} />
      <View style={styles.copy}>
        <Text numberOfLines={1} style={styles.title}>
          {playlist.title}
        </Text>
        <Text numberOfLines={1} style={styles.meta}>
          {playlist.trackCount ?? playlist.trackIds.length} tracks · {playlist.subtitle}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.98 }],
  },
  copy: {
    gap: 2,
  },
  title: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  meta: {
    ...typography.caption,
    color: colors.textMuted,
  },
});
