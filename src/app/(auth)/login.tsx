import { Ionicons } from '@expo/vector-icons';
import { useAuthRequest } from 'expo-auth-session';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { exchangeAuthCodeForTokens, getOAuthConfig } from '@/services/auth';
import { useAuthStore } from '@/stores/useAuthStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';

export default function LoginScreen() {
  const oauthConfig = useMemo(() => getOAuthConfig(), []);
  const signInAsDemo = useAuthStore((state) => state.signInAsDemo);
  const signInWithTokens = useAuthStore((state) => state.signInWithTokens);
  const authError = useAuthStore((state) => state.authError);
  const setAuthError = useAuthStore((state) => state.setAuthError);
  const [exchangeDone, setExchangeDone] = useState(false);

  const [request, response, promptAsync] = useAuthRequest(
    {
      clientId: oauthConfig.clientId || 'unconfigured',
      scopes: oauthConfig.scopes,
      usePKCE: true,
      redirectUri: oauthConfig.redirectUri,
    },
    oauthConfig.discovery,
  );
  const isExchanging =
    response?.type === 'success' && oauthConfig.isConfigured && !exchangeDone;

  useEffect(() => {
    if (!response) return;

    if (response.type === 'error') {
      const message = response.error?.message ?? 'Authorization failed. Please try again.';
      queueMicrotask(() => setAuthError(message));
      return;
    }

    if (response.type === 'success' && response.params.code && oauthConfig.isConfigured) {
      let active = true;

      exchangeAuthCodeForTokens(response.params.code, request?.codeVerifier, oauthConfig)
        .then((tokens) => {
          if (active) {
            return signInWithTokens(tokens);
          }
          return undefined;
        })
        .catch((err: unknown) => {
          if (active) {
            const message =
              err instanceof Error ? err.message : 'Unable to exchange authorization code.';
            setAuthError(message);
          }
        })
        .finally(() => {
          if (active) setExchangeDone(true);
        });

      return () => {
        active = false;
      };
    }

    return undefined;
  }, [response, oauthConfig, request?.codeVerifier, setAuthError, signInWithTokens]);

  const handleOAuthPress = async () => {
    if (!oauthConfig.isConfigured) {
      setAuthError(
        'Set EXPO_PUBLIC_OAUTH_CLIENT_ID in .env to enable live OAuth PKCE sign-in, or continue with Demo Library below.',
      );
      return;
    }
    setAuthError(null);
    await promptAsync();
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.bgGlowTop} />
      <View style={styles.bgGlowBottom} />

      <View style={styles.content}>
        <Animated.View entering={FadeInUp.duration(500)} style={styles.heroBlock}>
          <View style={styles.logoMark}>
            <Ionicons name="musical-notes" size={34} color={colors.accentText} />
          </View>
          <Text style={styles.brand}>Tunely</Text>
          <Text style={styles.tagline}>
            Your music, playlists, and listening sessions in one fast, distraction-free space.
          </Text>
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(140).duration(500)} style={styles.featureList}>
          <FeaturePill icon="shield-checkmark" label="YouTube Music search & library" />
          <FeaturePill icon="flash" label="Link your YouTube account for playlists" />
          <FeaturePill icon="disc" label="Mini-player, queue & liked songs" />
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(240).duration(500)} style={styles.actions}>
          {authError ? (
            <View style={styles.errorBanner}>
              <Ionicons name="information-circle" size={18} color={colors.warning} />
              <Text style={styles.errorText}>{authError}</Text>
            </View>
          ) : null}

          <Pressable
            onPress={() => void signInAsDemo()}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.buttonPressed]}
            accessibilityRole="button"
            accessibilityLabel="Continue with Demo Library"
          >
            <Ionicons name="play" size={18} color={colors.accentText} />
            <Text style={styles.primaryButtonText}>Continue with Demo Library</Text>
          </Pressable>

          <Pressable
            onPress={() => void handleOAuthPress()}
            disabled={isExchanging || (oauthConfig.isConfigured && !request)}
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && styles.buttonPressed,
              isExchanging && styles.buttonDisabled,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Sign in with OAuth PKCE"
          >
            {isExchanging ? (
              <ActivityIndicator size="small" color={colors.textPrimary} />
            ) : (
              <Ionicons name="key-outline" size={18} color={colors.textPrimary} />
            )}
            <Text style={styles.secondaryButtonText}>
              {oauthConfig.isConfigured ? 'Connect with OAuth (PKCE)' : 'OAuth Sign-In (Env Setup)'}
            </Text>
          </Pressable>

          <Text style={styles.redirectHint}>
            Redirect URI: {oauthConfig.redirectUri}
          </Text>
        </Animated.View>
      </View>
    </SafeAreaView>
  );
}

function FeaturePill({ icon, label }: { icon: keyof typeof Ionicons.glyphMap; label: string }) {
  return (
    <View style={styles.featureRow}>
      <View style={styles.featureIcon}>
        <Ionicons name={icon} size={16} color={colors.accent} />
      </View>
      <Text style={styles.featureText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  bgGlowTop: {
    position: 'absolute',
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: 'rgba(46, 229, 157, 0.12)',
    top: -110,
    right: -90,
  },
  bgGlowBottom: {
    position: 'absolute',
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: 'rgba(124, 108, 255, 0.14)',
    bottom: -90,
    left: -80,
  },
  content: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xxxl * 1.4,
    paddingBottom: spacing.xxl,
  },
  heroBlock: {
    gap: spacing.md,
  },
  logoMark: {
    width: 68,
    height: 68,
    borderRadius: 22,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  brand: {
    fontSize: 42,
    lineHeight: 46,
    fontWeight: '800',
    letterSpacing: -1.2,
    color: colors.textPrimary,
  },
  tagline: {
    ...typography.body,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textSecondary,
    maxWidth: 320,
  },
  featureList: {
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  featureIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.accentMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  featureText: {
    ...typography.body,
    color: colors.textPrimary,
    fontWeight: '500',
  },
  actions: {
    gap: spacing.md,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    backgroundColor: 'rgba(255, 181, 71, 0.1)',
    borderColor: 'rgba(255, 181, 71, 0.35)',
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  errorText: {
    ...typography.caption,
    color: colors.warning,
    flex: 1,
    lineHeight: 18,
  },
  primaryButton: {
    height: 54,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  primaryButtonText: {
    ...typography.subtitle,
    fontSize: 16,
    color: colors.accentText,
    fontWeight: '700',
  },
  secondaryButton: {
    height: 52,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  secondaryButtonText: {
    ...typography.subtitle,
    color: colors.textPrimary,
  },
  buttonPressed: {
    opacity: 0.86,
    transform: [{ scale: 0.99 }],
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  redirectHint: {
    ...typography.micro,
    color: colors.textMuted,
    textAlign: 'center',
  },
});
