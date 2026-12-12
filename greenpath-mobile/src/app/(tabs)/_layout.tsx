import { Tabs } from 'expo-router';
import GlassTabBar from '@/components/ui/glass-tab-bar';

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={(props) => <GlassTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home' }} />
      <Tabs.Screen name="wallet" options={{ title: 'Wallet' }} />
      {/* Services stays a normal tab screen so it is still navigable — Home's
          "Book a ride"/"Find a ride" tiles, Account and Activity all push to
          it. It just gets no button in the bar; see BAR_TABS in
          components/ui/glass-tab-bar.tsx. Do NOT use `href: null`/`hidden`
          here: those redirect away from the screen when it is focused. */}
      <Tabs.Screen name="services" options={{ title: 'Services' }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity' }} />
      <Tabs.Screen name="account" options={{ title: 'Account' }} />
    </Tabs>
  );
}
