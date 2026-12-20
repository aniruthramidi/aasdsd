import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router/js-tabs';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniPlayer } from '@/components/MiniPlayer';
import { colors, spacing } from '@/theme/tokens';

export const TAB_BAR_HEIGHT = 62;

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const tabBarHeight = TAB_BAR_HEIGHT + insets.bottom;

  return (
    <View style={styles.container}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.accent,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarHideOnKeyboard: true,
          tabBarStyle: {
            backgroundColor: colors.tabBar,
            borderTopColor: colors.borderSubtle,
            borderTopWidth: StyleSheet.hairlineWidth,
            height: tabBarHeight,
            paddingTop: spacing.xs + 2,
            paddingBottom: Math.max(insets.bottom, spacing.xs),
            paddingHorizontal: spacing.sm,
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

      <MiniPlayer bottomOffset={tabBarHeight + spacing.sm} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
});
