import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniPlayer } from '@/components/MiniPlayer';
import { colors, glass, spacing } from '@/theme/tokens';

export const TAB_BAR_HEIGHT = 64;

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const dockBottom = Math.max(insets.bottom, 12);
  const tabBarHeight = TAB_BAR_HEIGHT + dockBottom;

  return (
    <View style={styles.container}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarHideOnKeyboard: true,
          tabBarBackground: () => (
            <BlurView intensity={glass.blurIntensity} tint="dark" style={styles.dockBlur} />
          ),
          tabBarStyle: {
            position: 'absolute',
            left: spacing.md,
            right: spacing.md,
            bottom: dockBottom,
            backgroundColor: colors.tabBar,
            borderColor: glass.border,
            borderWidth: StyleSheet.hairlineWidth,
            borderRadius: 28,
            height: TAB_BAR_HEIGHT,
            paddingTop: spacing.sm,
            paddingBottom: spacing.sm,
            paddingHorizontal: spacing.sm,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 14 },
            shadowOpacity: 0.45,
            shadowRadius: 24,
            elevation: 14,
          },
          tabBarLabelStyle: {
            fontSize: 11,
            fontWeight: '600',
            marginTop: 2,
            textAlign: 'center',
            alignSelf: 'center',
          },
          tabBarItemStyle: {
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: 4,
          },
          tabBarIconStyle: { alignSelf: 'center', marginHorizontal: 'auto' },
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'home' : 'home-outline'} size={22} color={focused ? colors.accent : colors.textMuted} />
            ),
          }}
        />
        <Tabs.Screen
          name="search"
          options={{
            title: 'Search',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'search' : 'search-outline'} size={22} color={focused ? colors.accent : colors.textMuted} />
            ),
          }}
        />
        <Tabs.Screen
          name="lyrics"
          options={{
            title: 'Lyrics',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'mic' : 'mic-outline'} size={22} color={focused ? colors.accent : colors.textMuted} />
            ),
          }}
        />
        <Tabs.Screen
          name="library"
          options={{
            title: 'Library',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'library' : 'library-outline'} size={22} color={focused ? colors.accent : colors.textMuted} />
            ),
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            tabBarAccessibilityLabel: 'Profile and settings',
            tabBarIcon: ({ focused }) => (
              <Ionicons name={focused ? 'person' : 'person-outline'} size={22} color={focused ? colors.accent : colors.textMuted} />
            ),
          }}
        />
      </Tabs>

      <MiniPlayer bottomOffset={tabBarHeight + spacing.md} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  dockBlur: {
    ...StyleSheet.absoluteFill,
    borderRadius: 28,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
});
