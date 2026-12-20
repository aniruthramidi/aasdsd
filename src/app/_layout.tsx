import { DarkTheme, Stack, ThemeProvider, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PreviewAudioPlayer } from '@/components/PreviewAudioPlayer';
import { useAuthStore } from '@/stores/useAuthStore';
import { useDiscordStore } from '@/stores/useDiscordStore';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { useOnboardingStore } from '@/stores/useOnboardingStore';
import { useSettingsStore } from '@/stores/useSettingsStore';
import { colors } from '@/theme/tokens';

const tunelyTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.surface,
    text: colors.textPrimary,
    border: colors.border,
    primary: colors.accent,
    notification: colors.secondary,
  },
};

function RootNavigator() {
  const status = useAuthStore((state) => state.status);
  const hydrate = useAuthStore((state) => state.hydrate);
  const segments = useSegments();
  const router = useRouter();

  const hydrateSettings = useSettingsStore((state) => state.hydrate);
  const hydrateDiscord = useDiscordStore((state) => state.hydrate);
  const hydrateLibrary = useLibraryStore((state) => state.hydrate);
  const onboardingHydrated = useOnboardingStore((state) => state.hydrated);
  const onboardingCompleted = useOnboardingStore((state) => state.completed);
  const hydrateOnboarding = useOnboardingStore((state) => state.hydrate);

  useEffect(() => {
    void hydrate();
    void hydrateLibrary();
    void hydrateOnboarding();
    // Discord status needs the persisted backend URL first; its
    // presence sync then works without opening Profile.
    void hydrateSettings().then(() => hydrateDiscord());
  }, [hydrate, hydrateSettings, hydrateOnboarding, hydrateDiscord, hydrateLibrary]);

  useEffect(() => {
    if (status === 'hydrating' || !onboardingHydrated) return;
    const inAuthGroup = segments[0] === '(auth)';
    const inOnboardingGroup = segments[0] === '(onboarding)';

    if (!onboardingCompleted && !inOnboardingGroup) {
      // First launch (or after a reset): Get Started comes before
      // login. An existing session is left untouched — finishing
      // onboarding goes straight to the tabs when authenticated.
      router.replace('/(onboarding)');
    } else if (status === 'unauthenticated' && !inAuthGroup && !inOnboardingGroup) {
      router.replace('/(auth)/login');
    } else if (status === 'authenticated' && inAuthGroup) {
      router.replace('/(tabs)');
    }
    // Authenticated + in onboarding is allowed: Profile's edit/redo
    // flow lives there and navigates back when it finishes.
  }, [status, onboardingHydrated, onboardingCompleted, segments, router]);

  if (status === 'hydrating' || !onboardingHydrated) {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    );
  }

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="(onboarding)" options={{ animation: 'fade' }} />
        <Stack.Screen name="(auth)" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen
          name="playlist/[id]"
          options={{
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
        <Stack.Screen
          name="album/[id]"
          options={{
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
        <Stack.Screen
          name="free-music"
          options={{
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
        <Stack.Screen
          name="create-ai-song"
          options={{
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
        <Stack.Screen
          name="wrapped"
          options={{
            animation: 'slide_from_bottom',
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
        <Stack.Screen
          name="player"
          options={{
            presentation: 'modal',
            animation: 'slide_from_bottom',
            // No swipe-to-dismiss anywhere on the player: it closes
            // only via the top grab bar (tap or drag down on it).
            gestureEnabled: false,
            contentStyle: { backgroundColor: colors.bg },
          }}
        />
      </Stack>
      <PreviewAudioPlayer />
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ThemeProvider value={tunelyTheme}>
          <StatusBar style="light" />
          <RootNavigator />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  splash: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
