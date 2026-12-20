import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { colors, radii, spacing } from '@/theme/tokens';

export function SkeletonRows({ count = 6 }: { count?: number }) {
  const opacity = useSharedValue(0.45);
  useEffect(() => {
    opacity.value = withRepeat(withTiming(1, { duration: 700 }), -1, true);
  }, [opacity]);
  const pulse = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <View style={styles.wrap} accessibilityLabel="Loading">
      {Array.from({ length: count }).map((_, i) => (
        <Animated.View key={i} style={[styles.row, pulse]}>
          <View style={styles.thumb} />
          <View style={styles.meta}>
            <View style={[styles.line, styles.lineWide]} />
            <View style={[styles.line, styles.lineNarrow]} />
          </View>
        </Animated.View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingTop: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
  },
  thumb: {
    width: 48, height: 48, borderRadius: 10,
    backgroundColor: colors.surfaceElevated,
  },
  meta: { flex: 1, gap: spacing.sm },
  line: { height: 12, borderRadius: radii.sm, backgroundColor: colors.surfaceElevated },
  lineWide: { width: '62%' },
  lineNarrow: { width: '38%' },
});
