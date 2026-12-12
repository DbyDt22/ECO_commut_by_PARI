// Bottom tab bar matching the design PDF: a solid dark rounded pill,
// floating with margin on all sides, real vector icons, a soft light
// circle behind the active icon, and a small notification dot on
// Account. Deliberately plain React Native (Pressable, no
// GestureDetector/Reanimated/BlurView) — the PDF's bar is a flat solid
// color, not an actual blur, and dropping the gesture-handler/reanimated
// dependency here also removes a class of native crashes the animated
// version was hitting. Passed as the `tabBar` prop to expo-router's
// <Tabs/>.
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { colors, radii } from '../../lib/theme';

type IconName = keyof typeof Ionicons.glyphMap;

const TAB_ICONS: Record<string, { active: IconName; inactive: IconName }> = {
  home: { active: 'home', inactive: 'home-outline' },
  wallet: { active: 'wallet', inactive: 'wallet-outline' },
  services: { active: 'apps', inactive: 'apps' },
  activity: { active: 'bookmark-outline', inactive: 'bookmark-outline' },
  account: { active: 'person-outline', inactive: 'person-outline' },
};

const TAB_LABELS: Record<string, string> = {
  home: 'Home',
  wallet: 'Wallet',
  services: 'Services',
  activity: 'Activity',
  account: 'Account',
};

// Which routes get a button, and in what order. `services` is intentionally
// absent: it is still a tab route (Home's ride tiles, Account and Activity
// push to it) but Wallet took its place in the bar.
const BAR_TABS = ['home', 'wallet', 'activity', 'account'];

function TabButton({
  routeName,
  focused,
  onPress,
  showDot,
}: {
  routeName: string;
  focused: boolean;
  onPress: () => void;
  showDot?: boolean;
}) {
  const icons = TAB_ICONS[routeName];

  return (
    <Pressable
      onPress={() => {
        Haptics.selectionAsync();
        onPress();
      }}
      style={[styles.tabButton, focused && styles.tabButtonFocused]}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityState={{ selected: focused }}
    >
      <View style={[styles.iconChip, focused && styles.iconChipFocused]}>
        <Ionicons
          name={icons ? (focused ? icons.active : icons.inactive) : 'ellipse'}
          size={24}
          color={focused ? colors.lime : 'rgba(255,255,255,0.72)'}
        />
        {showDot ? <View style={styles.dot} /> : null}
      </View>
      <Text style={[styles.label, focused && styles.labelFocused]}>
        {TAB_LABELS[routeName] ?? routeName}
      </Text>
    </Pressable>
  );
}

export default function GlassTabBar({
  state,
  emitter,
  navigateToTab,
}: {
  state: any;
  emitter: any;
  navigateToTab: (routeKey: string) => void;
}) {
  const insets = useSafeAreaInsets();

  return (
    <View
      style={[styles.wrap, { bottom: Math.max(insets.bottom, 14) }]}
      pointerEvents="box-none"
    >
      <View style={styles.bar}>
        <View style={styles.row}>
          {BAR_TABS.map((name) => {
            const index = state.routes.findIndex((r: any) => r.name === name);
            if (index === -1) {
              return null;
            }
            const route = state.routes[index];
            const focused = state.index === index;

            function handlePress() {
              const event = emitter.emit({
                type: 'tabPress',
                target: route.key,
                canPreventDefault: true,
              });

              if (!focused && !event.defaultPrevented) {
                navigateToTab(route.key);
              }
            }

            return (
              <TabButton
                key={route.key}
                routeName={route.name}
                focused={focused}
                onPress={handlePress}
                showDot={route.name === 'account'}
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 18,
    right: 18,
  },
  bar: {
    height: 78,
    borderRadius: 40,
    backgroundColor: 'rgba(58, 92, 82, 0.62)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 10,
  },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 6,
  },
  tabButton: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minWidth: 72,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 24,
  },
  tabButtonFocused: {
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  iconChip: {
    width: 40,
    height: 28,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconChipFocused: {},
  dot: {
    position: 'absolute',
    top: -1,
    right: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.lime,
    borderWidth: 1.5,
    borderColor: 'rgba(27, 48, 43, 0.92)',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.72)',
  },
  labelFocused: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
