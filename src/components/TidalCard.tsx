import { Ionicons } from '@expo/vector-icons';
import * as Linking from 'expo-linking';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Pressable, StyleSheet, Text,
  TextInput, View,
} from 'react-native';
import { tunelyApi, type TidalItem, type TidalStatus } from '@/services/api';
import { colors, radii, spacing, typography } from '@/theme/tokens';

/**
 * TIDAL card (Profile): link the user's own TIDAL account via device
 * OAuth (backend holds the tokens; the app never sees them), then show
 * their TIDAL playlists + TIDAL search. Metadata only -- tapping an
 * item opens it in TIDAL ("Open in TIDAL"); nothing plays extracted
 * audio in Tunely.
 */
export function TidalCard() {
  const [status, setStatus] = useState<TidalStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [playlists, setPlaylists] = useState<TidalItem[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TidalItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
  }, []);

  const loadPlaylists = useCallback(async () => {
    try {
      setPlaylists(await tunelyApi.tidalPlaylists());
    } catch {
      setPlaylists([]);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await tunelyApi.tidalStatus();
      setStatus(next);
      if (next.linked) void loadPlaylists();
    } catch {
      setStatus({ configured: false, linked: false, pending: false,
                  username: null, reason: 'Backend unreachable.' });
    }
  }, [loadPlaylists]);

  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    return () => { clearTimeout(timer); stopPolling(); };
  }, [refresh, stopPolling]);

  const connect = async () => {
    setBusy(true); setNote(null);
    try {
      const start = await tunelyApi.tidalLoginStart();
      setPendingCode(start.userCode);
      if (start.verificationUrl) {
        await Linking.openURL(start.verificationUrl);
      }
      setNote('Approve in the browser with your TIDAL account, '
        + 'then come back here.');
      stopPolling();
      const deadline = Date.now() + start.expiresIn * 1000;
      pollRef.current = setInterval(async () => {
        try {
          const check = await tunelyApi.tidalLoginCheck();
          if (check.linked) {
            stopPolling();
            setPendingCode(null);
            setNote(null);
            setStatus(check);
            void loadPlaylists();
          } else if (check.expired || Date.now() > deadline) {
            stopPolling();
            setPendingCode(null);
            setNote('TIDAL login expired. Tap Connect TIDAL to try again.');
            void refresh();
          }
        } catch {
          // transient; keep polling until the deadline
          if (Date.now() > deadline) stopPolling();
        }
      }, Math.max(3, start.interval) * 1000);
    } catch (err) {
      Alert.alert('TIDAL linking unavailable',
        err instanceof Error ? err.message : 'Try again later.');
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    Alert.alert('Disconnect TIDAL?',
      'Tunely will forget the linked TIDAL account on the server.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect', style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                await tunelyApi.tidalLogout();
                setPlaylists([]); setResults(null); setPendingCode(null);
                await refresh();
              } catch (err) {
                Alert.alert('Could not disconnect',
                  err instanceof Error ? err.message : 'Try again later.');
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ]);
  };

  const search = async () => {
    if (!query.trim()) return;
    setSearching(true);
    try {
      setResults(await tunelyApi.tidalSearch(query));
    } catch (err) {
      Alert.alert('TIDAL search failed',
        err instanceof Error ? err.message : 'Try again later.');
    } finally {
      setSearching(false);
    }
  };

  const openInTidal = (item: TidalItem) => {
    if (item.tidalUrl) void Linking.openURL(item.tidalUrl);
  };

  const linked = status?.linked ?? false;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>TIDAL</Text>
      <View style={styles.infoRow}>
        <Ionicons name="musical-notes" size={20} color={colors.textPrimary} />
        <Text style={styles.infoTitle}>Account</Text>
        <Text style={styles.infoValue}>
          {status === null ? 'Checking…'
            : linked ? `Linked ✓${status.username ? ` · ${status.username}` : ''}`
            : status.configured ? 'Not linked' : 'Not set up on server'}
        </Text>
      </View>

      {!linked ? (
        <>
          <Text style={styles.helper}>
            Link your TIDAL account to see your playlists and search TIDAL
            here. Songs open in TIDAL — Tunely does not play TIDAL audio.
          </Text>
          {pendingCode ? (
            <Text style={styles.helper}>Code: {pendingCode}</Text>
          ) : null}
          {note ? <Text style={styles.helper}>{note}</Text> : null}
          <Pressable onPress={() => void connect()} disabled={busy}
            style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
            accessibilityRole="button" accessibilityLabel="Connect TIDAL">
            {busy
              ? <ActivityIndicator size="small" color={colors.accentText} />
              : <Text style={styles.primaryBtnText}>Connect TIDAL</Text>}
          </Pressable>
        </>
      ) : (
        <>
          <View style={styles.searchRow}>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search TIDAL"
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
              autoCapitalize="none" autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => void search()}
            />
            <Pressable onPress={() => void search()} disabled={searching}
              style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
              accessibilityRole="button" accessibilityLabel="Search TIDAL">
              {searching
                ? <ActivityIndicator size="small" color={colors.accentText} />
                : <Text style={styles.primaryBtnText}>Search</Text>}
            </Pressable>
          </View>

          {results !== null ? (
            <>
              <Text style={styles.subLabel}>TIDAL RESULTS</Text>
              {results.length === 0
                ? <Text style={styles.helper}>No TIDAL results.</Text>
                : results.slice(0, 10).map((item) => (
                    <TidalRow key={`${item.type}-${item.id}`} item={item}
                      onPress={() => openInTidal(item)} />
                  ))}
            </>
          ) : null}

          <Text style={styles.subLabel}>YOUR TIDAL PLAYLISTS</Text>
          {playlists.length === 0
            ? <Text style={styles.helper}>No TIDAL playlists found.</Text>
            : playlists.slice(0, 10).map((item) => (
                <TidalRow key={item.id} item={item}
                  onPress={() => openInTidal(item)} />
              ))}

          <Pressable onPress={disconnect} disabled={busy}
            style={styles.ghostBtn}
            accessibilityRole="button" accessibilityLabel="Disconnect TIDAL">
            <Text style={styles.ghostBtnText}>Disconnect TIDAL</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

function TidalRow({ item, onPress }: { item: TidalItem; onPress: () => void }) {
  const subtitle = [
    item.artist,
    item.album,
    item.trackCount != null ? `${item.trackCount} tracks` : null,
    item.type,
  ].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`Open ${item.title} in TIDAL`}>
      {item.cover ? (
        <Image source={{ uri: item.cover }} style={styles.cover}
          accessibilityLabel={`${item.title} cover`} />
      ) : (
        <View style={[styles.cover, styles.coverFallback]}>
          <Ionicons name="musical-note" size={18} color={colors.textMuted} />
        </View>
      )}
      <View style={styles.rowMeta}>
        <Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text>
        {subtitle ? (
          <Text style={styles.rowSubtitle} numberOfLines={1}>{subtitle}</Text>
        ) : null}
      </View>
      <Text style={styles.openLabel}>Open in TIDAL</Text>
      <Ionicons name="open-outline" size={16} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: {
    marginHorizontal: spacing.lg, backgroundColor: colors.surface,
    borderRadius: radii.xl, padding: spacing.lg, gap: spacing.md,
    borderWidth: 1, borderColor: colors.borderSubtle,
  },
  sectionLabel: { ...typography.micro, color: colors.textMuted, letterSpacing: 1 },
  subLabel: { ...typography.micro, color: colors.textMuted, letterSpacing: 1 },
  helper: { ...typography.body, color: colors.textSecondary, lineHeight: 19 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  infoTitle: { ...typography.body, color: colors.textPrimary, flex: 1 },
  infoValue: {
    ...typography.caption, color: colors.textSecondary,
    flexShrink: 1, textAlign: 'right',
  },
  primaryBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: spacing.sm, paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm + 4, borderRadius: radii.pill,
    backgroundColor: colors.accent, minHeight: 44,
  },
  primaryBtnText: { ...typography.subtitle, color: colors.accentText, fontWeight: '700' },
  ghostBtn: {
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm + 4,
    borderRadius: radii.pill, alignItems: 'center',
  },
  ghostBtnText: { ...typography.subtitle, color: colors.textSecondary },
  searchRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  searchInput: {
    flex: 1, backgroundColor: colors.surfaceElevated, borderRadius: radii.md,
    borderWidth: 1, borderColor: colors.border,
    paddingHorizontal: spacing.md, paddingVertical: spacing.md,
    color: colors.textPrimary, ...typography.body,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingVertical: spacing.xs,
  },
  cover: { width: 44, height: 44, borderRadius: radii.sm },
  coverFallback: {
    backgroundColor: colors.surfaceElevated,
    alignItems: 'center', justifyContent: 'center',
  },
  rowMeta: { flex: 1, gap: 2 },
  rowTitle: { ...typography.subtitle, color: colors.textPrimary },
  rowSubtitle: { ...typography.caption, color: colors.textSecondary },
  openLabel: { ...typography.caption, color: colors.accent },
  pressed: { opacity: 0.82 },
});
