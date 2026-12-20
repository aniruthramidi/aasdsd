import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Glass } from '@/components/Glass';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { colors, spacing, typography } from '@/theme/tokens';

export function WrappedCard() {
  const playCounts = useLibraryStore((s) => s.playCounts);
  const estimatedListeningMs = useLibraryStore((s) => s.estimatedListeningMs);
  const totalPlays = Object.values(playCounts).reduce((a, b) => a + b, 0);
  const minutes = Math.round(estimatedListeningMs / 60_000);
  return (
    <Pressable
      onPress={() => router.push('/wrapped')}
      style={({ pressed }) => pressed && styles.pressed}
      accessibilityRole="button"
      accessibilityLabel="Open your Tunely Wrapped"
    >
      <Glass style={styles.card}>
        <View style={styles.icon}>
          <Ionicons name="sparkles" size={22} color={colors.accentText} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.title}>Your Tunely Wrapped</Text>
          <Text numberOfLines={1} style={styles.subtitle}>
            {totalPlays > 0
              ? `${totalPlays} plays · ~${minutes} minutes on this device`
              : 'Play some songs and your stats will appear here'}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Glass>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    padding: spacing.lg, marginHorizontal: spacing.lg,
  },
  icon: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  copy: { flex: 1, gap: 2 },
  title: { ...typography.subtitle, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
});
