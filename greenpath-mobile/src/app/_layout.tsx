import { useCallback, useState } from 'react';
import { DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';

import StartupSplash from '@/components/startup-splash';

export default function RootLayout() {
  const [showSplash, setShowSplash] = useState(true);

  const finishSplash = useCallback(() => {
    setShowSplash(false);
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <BottomSheetModalProvider>
        <ThemeProvider value={DefaultTheme}>
          {showSplash ? (
            <StartupSplash onFinish={finishSplash} />
          ) : (
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: {
                  backgroundColor: '#F4FAF7',
                },
              }}
            >
              <Stack.Screen name="index" />
              <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
              <Stack.Screen name="register" />
              <Stack.Screen name="forgot-password" />
              <Stack.Screen name="verify-email" />
              <Stack.Screen name="explore" />
              <Stack.Screen
                name="map-picker"
                options={{ animation: 'slide_from_bottom', gestureEnabled: true }}
              />
              <Stack.Screen name="trip/[id]" />
              <Stack.Screen name="driver-trips" />
              <Stack.Screen name="emergency-contacts" />
              <Stack.Screen name="admin-alerts" />
              <Stack.Screen name="vehicles" />
              <Stack.Screen name="offer-ride" />
              <Stack.Screen name="trip-requests" />
            </Stack>
          )}
        </ThemeProvider>
      </BottomSheetModalProvider>
    </GestureHandlerRootView>
  );
}