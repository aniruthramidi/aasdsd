import { BlurView } from 'expo-blur';
import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { glass, radii } from '@/theme/tokens';

interface GlassProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  intensity?: number;
  radius?: number;
}

/**
 * Tunely's own glass surface: real blur where supported, translucent
 * fill + hairline highlight everywhere (Android blur can be costly,
 * so it uses the tinted fallback).
 */
export function Glass({ children, style, intensity = glass.blurIntensity, radius = radii.glass }: GlassProps) {
  const shape = { borderRadius: radius };
  if (Platform.OS === 'android') {
    return <View style={[styles.base, styles.fallback, shape, style]}>{children}</View>;
  }
  return (
    <BlurView intensity={intensity} tint="dark" style={[styles.base, shape, style]}>
      <View pointerEvents="none" style={[styles.sheen, shape]} />
      {children}
    </BlurView>
  );
}

const styles = StyleSheet.create({
  base: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: glass.border,
    backgroundColor: glass.fillSoft,
    shadowColor: glass.shadow,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.35,
    shadowRadius: 24,
    elevation: 10,
  },
  fallback: { backgroundColor: 'rgba(28, 36, 31, 0.88)' },
  sheen: {
    ...StyleSheet.absoluteFill,
    borderTopWidth: 1,
    borderTopColor: glass.highlight,
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
});
