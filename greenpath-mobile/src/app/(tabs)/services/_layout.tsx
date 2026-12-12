import { Stack } from 'expo-router';

export default function ServicesLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: '#F4FAF7' },
      }}
    >
      <Stack.Screen name="index" />
    </Stack>
  );
}
