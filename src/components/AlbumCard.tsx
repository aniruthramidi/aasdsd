import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArtworkTile } from '@/components/ArtworkTile';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import type { Album } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

interface AlbumCardProps {
  album: Album;
  width?: number;
  onPress: () => void;
}

export function AlbumCard({ album, width = 152, onPress }: AlbumCardProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, { width }, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`Open album ${album.title} by ${album.artist}`}
    >
      {album.thumbnailUrl ? (
        <Image
          source={{ uri: squareArtworkUrl(album.thumbnailUrl, Math.max(320, width * 2)) }}
          style={{ width, height: width, aspectRatio: 1, borderRadius: radii.xl }}
          resizeMode="cover"
        />
      ) : (
        <ArtworkTile
          artwork={{ primary: '#163A3E', secondary: '#0A84FF', glow: '#536DFE', icon: 'disc' }}
          size={width}
          borderRadius={radii.xl}
        />
      )}
      <View style={styles.copy}>
        <Text numberOfLines={1} style={styles.title}>{album.title}</Text>
        <Text numberOfLines={1} style={styles.meta}>
          {album.artist}{album.year ? ` · ${album.year}` : ''}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm },
  pressed: { opacity: 0.78, transform: [{ scale: 0.98 }] },
  copy: { gap: 2 },
  title: { ...typography.subtitle, color: colors.textPrimary },
  meta: { ...typography.caption, color: colors.textMuted },
});
