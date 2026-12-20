import { Ionicons } from '@expo/vector-icons';
import { Image, StyleSheet, View } from 'react-native';
import type { ArtworkPalette } from '@/types/music';
import { squareArtworkUrl } from '@/utils/artwork';

interface ArtworkTileProps {
  artwork: ArtworkPalette;
  size: number;
  borderRadius?: number;
  showRing?: boolean;
  thumbnailUrl?: string;
}

export function ArtworkTile({
  artwork,
  size,
  borderRadius = 12,
  showRing = true,
  thumbnailUrl,
}: ArtworkTileProps) {
  if (thumbnailUrl) {
    return (
      <Image
        source={{ uri: squareArtworkUrl(thumbnailUrl, Math.max(192, size * 2)) }}
        style={{ width: size, height: size, borderRadius }}
        resizeMode="cover"
      />
    );
  }
  const iconSize = Math.max(16, Math.round(size * 0.42));
  const glowSize = Math.round(size * 0.82);

  return (
    <View
      style={[
        styles.container,
        {
          width: size,
          height: size,
          borderRadius,
          backgroundColor: artwork.primary,
        },
      ]}
    >
      <View
        style={[
          styles.glow,
          {
            width: glowSize,
            height: glowSize,
            borderRadius: glowSize / 2,
            backgroundColor: artwork.glow,
            top: -glowSize * 0.25,
            right: -glowSize * 0.25,
          },
        ]}
      />
      <View
        style={[
          styles.accentOrb,
          {
            width: size * 0.56,
            height: size * 0.56,
            borderRadius: size * 0.28,
            backgroundColor: artwork.secondary,
            bottom: -size * 0.2,
            left: -size * 0.16,
          },
        ]}
      />
      {showRing && size >= 64 ? (
        <View
          style={[
            styles.ring,
            {
              width: size * 0.68,
              height: size * 0.68,
              borderRadius: size * 0.34,
            },
          ]}
        />
      ) : null}
      <Ionicons name={artwork.icon} size={iconSize} color="#FFFFFF" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.12)',
  },
  glow: {
    position: 'absolute',
    opacity: 0.48,
  },
  accentOrb: {
    position: 'absolute',
    opacity: 0.32,
  },
  ring: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
});
