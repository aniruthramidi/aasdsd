import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Glass } from '@/components/Glass';
import { tunelyApi } from '@/services/api';
import { useAuthStore } from '@/stores/useAuthStore';
import {
  PREFERRED_LANGUAGES,
  useOnboardingStore,
  type FavouriteArtist,
} from '@/stores/useOnboardingStore';
import { colors, radii, spacing, typography } from '@/theme/tokens';
import { squareArtworkUrl } from '@/utils/artwork';

type Step = 'welcome' | 'artists' | 'languages';

/** Suggested artists across the preferred languages; search adds anyone else. */
const SUGGESTED_ARTISTS = [
  'Arijit Singh',
  'Shreya Ghoshal',
  'Anirudh Ravichander',
  'Sid Sriram',
  'A. R. Rahman',
  'Diljit Dosanjh',
  'Armaan Malik',
  'Neha Kakkar',
  'Sonu Nigam',
  'Jonita Gandhi',
  'Taylor Swift',
  'Ed Sheeran',
];

interface ArtistSearchResult {
  artist: FavouriteArtist;
  subscribers: string | null;
}

const artistKey = (name: string) => name.trim().toLowerCase();

export default function OnboardingScreen() {
  const params = useLocalSearchParams<{ mode?: string; step?: string }>();
  // 'edit' jumps straight to the artists step from Profile; 'redo' starts
  // at the welcome screen. Neither is set on first launch.
  const mode = params.mode === 'edit' || params.mode === 'redo' ? params.mode : null;
  const initialStep: Step =
    params.step === 'languages' ? 'languages' : params.step === 'artists' || mode === 'edit'
      ? 'artists'
      : 'welcome';

  const authStatus = useAuthStore((state) => state.status);
  const continueAsGuest = useAuthStore((state) => state.continueAsGuest);
  const complete = useOnboardingStore((state) => state.complete);

  const [step, setStep] = useState<Step>(initialStep);
  const [selectedArtists, setSelectedArtists] = useState<FavouriteArtist[]>([]);
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  // Keyed by query so stale results never show for a newer search.
  const [searchState, setSearchState] = useState<{
    query: string;
    results: ArtistSearchResult[] | null;
    error: string | null;
  } | null>(null);

  // Draft selections start from the saved preferences every time the
  // flow is entered, and are only persisted when it finishes — leaving
  // mid-edit keeps the previously saved preferences.
  useFocusEffect(
    useCallback(() => {
      const saved = useOnboardingStore.getState();
      setSelectedArtists(saved.favouriteArtists);
      setSelectedLanguages(saved.languages);
      setStep(initialStep);
      setQuery('');
      setSearchState(null);
    }, [initialStep]),
  );

  // Real artist search against the backend, debounced.
  useEffect(() => {
    const q = query.trim();
    if (step !== 'artists' || q.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      tunelyApi
        .search(q, 'artists')
        .then(({ results }) => {
          if (cancelled) return;
          setSearchState({
            query: q,
            error: null,
            results: results
              .filter((result) => result.type === 'artist' && result.id)
              .map((result) => {
                const artist = result as Extract<typeof result, { type: 'artist' }>;
                return {
                  artist: {
                    id: artist.id,
                    name: artist.title || artist.name || 'Unknown artist',
                    thumbnailUrl: artist.thumbnailUrl,
                  },
                  subscribers: artist.subscribers ?? null,
                };
              }),
          });
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setSearchState({
            query: q,
            results: null,
            error:
              err instanceof Error ? err.message : 'Artist search failed. Try again.',
          });
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, step]);

  const isArtistSelected = (name: string) =>
    selectedArtists.some((artist) => artistKey(artist.name) === artistKey(name));

  const toggleArtist = (artist: FavouriteArtist) => {
    setSelectedArtists((current) =>
      current.some((item) => artistKey(item.name) === artistKey(artist.name))
        ? current.filter((item) => artistKey(item.name) !== artistKey(artist.name))
        : [...current, artist],
    );
  };

  const toggleLanguage = (language: string) => {
    setSelectedLanguages((current) =>
      current.includes(language)
        ? current.filter((item) => item !== language)
        : [...current, language],
    );
  };

  const exitToProfile = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/profile');
  };

  const finish = async (languages: string[]) => {
    if (saving) return;
    setSaving(true);
    try {
      await complete({ favouriteArtists: selectedArtists, languages });
      if (mode) {
        // Edit/redo from Profile returns there.
        router.replace('/(tabs)/profile');
      } else {
        // Straight to Home after languages — no login screen. A guest
        // session (status 'authenticated', no user) also keeps the
        // _layout gate from bouncing back to login; signing in stays
        // reachable from Profile.
        if (authStatus !== 'authenticated') await continueAsGuest();
        router.replace('/(tabs)');
      }
    } finally {
      setSaving(false);
    }
  };

  const goBack = () => {
    if (step === 'languages') setStep('artists');
    else if (step === 'artists' && mode !== 'edit') setStep('welcome');
    else exitToProfile();
  };

  if (step === 'welcome') {
    return (
      <SafeAreaView style={styles.safeArea}>
        {mode ? (
          <Pressable
            onPress={exitToProfile}
            hitSlop={12}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel="Close onboarding"
          >
            <Ionicons name="close" size={26} color={colors.textSecondary} />
          </Pressable>
        ) : null}
        <View style={styles.welcomeContent}>
          <View style={[styles.orb, styles.orbGreen]} pointerEvents="none" />
          <View style={[styles.orb, styles.orbPurple]} pointerEvents="none" />
          <Animated.View entering={FadeInDown.springify().damping(16)}>
            <Glass style={styles.logoGlass} radius={36}>
              <View style={styles.logoMark}>
                <Ionicons name="musical-notes" size={44} color={colors.accentText} />
              </View>
            </Glass>
          </Animated.View>
          <Animated.View entering={FadeInUp.delay(140).duration(520)} style={styles.welcomeCopy}>
            <Text style={styles.brand}>Tunely</Text>
            <Text style={styles.tagline}>Your music, beautifully in glass.</Text>
          </Animated.View>
        </View>
        <View style={styles.welcomeFooter}>
          <Pressable
            onPress={() => setStep('artists')}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Get Started"
          >
            <Text style={styles.primaryButtonText}>Get Started</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const isArtistsStep = step === 'artists';
  const showSearchResults = query.trim().length >= 2;
  const currentSearch =
    searchState?.query === query.trim() ? searchState : null;
  const searchResults = currentSearch?.results ?? null;
  const searchError = currentSearch?.error ?? null;

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.stepHeader}>
        <Pressable
          onPress={goBack}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={26} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.progressDots}>
          {(['welcome', 'artists', 'languages'] as Step[]).map((dotStep) => (
            <View
              key={dotStep}
              style={[styles.dot, dotStep === step && styles.dotActive]}
            />
          ))}
        </View>
        {mode ? (
          <Pressable
            onPress={exitToProfile}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Close onboarding"
          >
            <Ionicons name="close" size={26} color={colors.textSecondary} />
          </Pressable>
        ) : (
          <View style={styles.headerSpacer} />
        )}
      </View>

      <Text style={styles.stepTitle}>
        {isArtistsStep ? 'Pick your favourite artists' : 'Preferred languages'}
      </Text>
      <Text style={styles.stepSubtitle}>
        {isArtistsStep
          ? 'We’ll tune your home feed around them. Pick as many as you like.'
          : 'Choose the languages you listen in most.'}
      </Text>

      {isArtistsStep ? (
        <>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={18} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search artists"
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search artists"
            />
            {searching ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : query.length > 0 ? (
              <Pressable
                onPress={() => setQuery('')}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Clear artist search"
              >
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </Pressable>
            ) : null}
          </View>

          {selectedArtists.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.selectedRow}
              keyboardShouldPersistTaps="handled"
            >
              {selectedArtists.map((artist) => (
                <Pressable
                  key={artistKey(artist.name)}
                  onPress={() => toggleArtist(artist)}
                  style={styles.selectedChip}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${artist.name}`}
                >
                  <Text style={styles.selectedChipText}>{artist.name}</Text>
                  <Ionicons name="close" size={14} color={colors.accentText} />
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.stepContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {isArtistsStep ? (
          showSearchResults ? (
            searching && !searchResults ? (
              <View style={styles.searchStatus}>
                <ActivityIndicator color={colors.accent} />
                <Text style={styles.mutedText}>Searching artists…</Text>
              </View>
            ) : searchError ? (
              <Text style={styles.mutedText}>{searchError}</Text>
            ) : searchResults && searchResults.length > 0 ? (
              searchResults.map(({ artist, subscribers }) => {
                const selected = isArtistSelected(artist.name);
                return (
                  <Pressable
                    key={artist.id ?? artistKey(artist.name)}
                    onPress={() => toggleArtist(artist)}
                    style={({ pressed }) => [
                      styles.artistRow,
                      selected && styles.artistRowSelected,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`${selected ? 'Remove' : 'Add'} ${artist.name}`}
                  >
                    {artist.thumbnailUrl ? (
                      <Image
                        source={{ uri: squareArtworkUrl(artist.thumbnailUrl, 96) }}
                        style={styles.artistThumb}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={[styles.artistThumb, styles.artistThumbFallback]}>
                        <Ionicons name="person" size={20} color={colors.textMuted} />
                      </View>
                    )}
                    <View style={styles.artistCopy}>
                      <Text numberOfLines={1} style={styles.artistName}>
                        {artist.name}
                      </Text>
                      {subscribers ? (
                        <Text numberOfLines={1} style={styles.artistMeta}>
                          {subscribers}
                        </Text>
                      ) : null}
                    </View>
                    <Ionicons
                      name={selected ? 'checkmark-circle' : 'add-circle-outline'}
                      size={26}
                      color={selected ? colors.accent : colors.textMuted}
                    />
                  </Pressable>
                );
              })
            ) : (
              <Text style={styles.mutedText}>
                No artists found for “{query.trim()}”. Try another name.
              </Text>
            )
          ) : (
            <>
              <Text style={styles.sectionLabel}>SUGGESTED</Text>
              <View style={styles.chipGrid}>
                {SUGGESTED_ARTISTS.map((name) => {
                  const selected = isArtistSelected(name);
                  return (
                    <Pressable
                      key={name}
                      onPress={() => toggleArtist({ id: null, name, thumbnailUrl: null })}
                      style={({ pressed }) => [
                        styles.chip,
                        selected && styles.chipSelected,
                        pressed && styles.pressed,
                      ]}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${selected ? 'Remove' : 'Add'} ${name}`}
                    >
                      {selected ? (
                        <Ionicons name="checkmark" size={15} color={colors.accentText} />
                      ) : null}
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )
        ) : (
          <View style={styles.languageGrid}>
            {PREFERRED_LANGUAGES.map((language) => {
              const selected = selectedLanguages.includes(language);
              return (
                <Pressable
                  key={language}
                  onPress={() => toggleLanguage(language)}
                  style={({ pressed }) => [
                    styles.languageCard,
                    selected && styles.languageCardSelected,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${selected ? 'Remove' : 'Add'} ${language}`}
                >
                  <Text
                    style={[styles.languageText, selected && styles.languageTextSelected]}
                  >
                    {language}
                  </Text>
                  {selected ? (
                    <Ionicons name="checkmark-circle" size={18} color={colors.accent} />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>

      <View style={styles.footer}>
        <Pressable
          onPress={() => {
            if (isArtistsStep) {
              setSelectedArtists([]);
              setStep('languages');
            } else {
              void finish([]);
            }
          }}
          disabled={saving}
          hitSlop={8}
          style={styles.skipButton}
          accessibilityRole="button"
          accessibilityLabel={isArtistsStep ? 'Skip choosing artists' : 'Skip choosing languages'}
        >
          <Text style={styles.skipText}>Skip</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            if (isArtistsStep) setStep('languages');
            else void finish(selectedLanguages);
          }}
          disabled={saving}
          style={({ pressed }) => [
            styles.primaryButton,
            styles.footerPrimary,
            pressed && styles.pressed,
            saving && styles.disabled,
          ]}
          accessibilityRole="button"
          accessibilityLabel={
            isArtistsStep
              ? 'Continue to languages'
              : mode === 'edit'
                ? 'Save preferences'
                : 'Continue'
          }
        >
          {saving ? (
            <ActivityIndicator size="small" color={colors.accentText} />
          ) : (
            <Text style={styles.primaryButtonText}>
              {isArtistsStep ? 'Continue' : mode === 'edit' ? 'Save preferences' : 'Continue'}
            </Text>
          )}
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.bg },
  closeButton: { alignSelf: 'flex-end', padding: spacing.lg },
  welcomeContent: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  orb: { position: 'absolute', borderRadius: 999 },
  orbGreen: {
    width: 260, height: 260, top: '12%', right: -90,
    backgroundColor: 'rgba(29,185,84,0.22)',
  },
  orbPurple: {
    width: 220, height: 220, bottom: '16%', left: -80,
    backgroundColor: 'rgba(191,90,242,0.18)',
  },
  logoGlass: { padding: spacing.md },
  welcomeCopy: { alignItems: 'center', gap: spacing.sm },
  tagline: { ...typography.body, fontSize: 16, color: colors.textSecondary },
  logoMark: {
    width: 96,
    height: 96,
    borderRadius: 30,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brand: {
    fontSize: 48,
    lineHeight: 54,
    fontWeight: '800',
    letterSpacing: -1.4,
    color: colors.textPrimary,
  },
  welcomeFooter: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
  primaryButton: {
    height: 56,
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
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerSpacer: { width: 26 },
  progressDots: { flexDirection: 'row', gap: spacing.sm },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.surfaceElevated,
  },
  dotActive: { backgroundColor: colors.accent, width: 22 },
  stepTitle: {
    ...typography.hero,
    fontSize: 30,
    lineHeight: 36,
    color: colors.textPrimary,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.sm,
  },
  stepSubtitle: {
    ...typography.body,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textSecondary,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.sm,
    marginBottom: spacing.lg,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    paddingHorizontal: spacing.md,
    height: 48,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  searchInput: { flex: 1, ...typography.body, fontSize: 15, color: colors.textPrimary },
  selectedRow: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.sm,
    flexDirection: 'row',
  },
  selectedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  selectedChipText: { ...typography.caption, color: colors.accentText, fontWeight: '700' },
  stepContent: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.sm },
  sectionLabel: { ...typography.micro, color: colors.textMuted, letterSpacing: 1 },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  chipSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { ...typography.subtitle, color: colors.textPrimary },
  chipTextSelected: { color: colors.accentText, fontWeight: '700' },
  searchStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
  },
  mutedText: { ...typography.body, color: colors.textSecondary, lineHeight: 20 },
  artistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.sm,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  artistRowSelected: { borderColor: colors.accent, backgroundColor: colors.accentMuted },
  artistThumb: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.surfaceElevated,
  },
  artistThumbFallback: { alignItems: 'center', justifyContent: 'center' },
  artistCopy: { flex: 1, gap: 1 },
  artistName: { ...typography.subtitle, fontSize: 16, color: colors.textPrimary },
  artistMeta: { ...typography.caption, color: colors.textSecondary },
  languageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  languageCard: {
    flexBasis: '31%',
    flexGrow: 1,
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.lg,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  languageCardSelected: { borderColor: colors.accent, backgroundColor: colors.accentMuted },
  languageText: { ...typography.subtitle, color: colors.textPrimary, textAlign: 'center' },
  languageTextSelected: { fontWeight: '700' },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bg,
  },
  skipButton: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  skipText: { ...typography.subtitle, fontSize: 16, color: colors.textSecondary },
  footerPrimary: { flex: 1 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.6 },
});
