// Module 4: the driver's own trips. Tap one to open the live-trip screen,
// where the driver starts it, shares location and completes it.
import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest, GeoPoint } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { describePoint } from '../lib/route-progress';
import { colors, softShadow } from '../lib/theme';
import ListRow from '../components/ui/list-row';

type DriverTrip = {
  id: string;
  status: string;
  departureTime: string;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsBooked: number;
  vehiclePlate: string;
  vehicleModel: string;
};

const STATUS_TEXT: Record<string, string> = {
  scheduled: 'Scheduled',
  in_progress: 'LIVE now',
  completed: 'Completed',
};

export default function DriverTripsScreen() {
  const [trips, setTrips] = useState<DriverTrip[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }
    const result = await apiRequest<{ trips: DriverTrip[] }>('/api/trips/mine', { token });
    if (!result.ok) {
      setError(result.message);
    } else {
      setError('');
      setTrips(result.data.trips);
    }
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>My trips</Text>
          </Animated.View>

          <Text style={styles.subtitle}>Open a trip to start it and share your live location.</Text>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {loading ? (
            <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
          ) : trips.length === 0 ? (
            <Text style={styles.empty}>No upcoming trips. Create one from the Services tab.</Text>
          ) : (
            <View style={styles.list}>
              {trips.map((trip, index) => (
                <Animated.View key={trip.id} entering={FadeInUp.duration(340).delay(index * 60)}>
                  <ListRow
                    icon={trip.status === 'in_progress' ? '🟢' : '🚐'}
                    iconTone={trip.status === 'in_progress' ? 'gradient' : 'tint'}
                    title={`${describePoint(trip.origin)} → ${describePoint(trip.destination)}`}
                    subtitle={`${formatDateTime(trip.departureTime)} · ${trip.vehiclePlate} · ${trip.seatsBooked}/${trip.seatCapacity} seats · ${
                      STATUS_TEXT[trip.status] ?? trip.status
                    }`}
                    onPress={() => router.push(`/trip/${trip.id}`)}
                  />
                </Animated.View>
              ))}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  safeArea: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 60, gap: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 10 },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
    ...softShadow,
  },
  heading: { color: colors.primaryDark, fontSize: 22, fontWeight: '700' },
  subtitle: { color: colors.subtitle, fontSize: 13 },
  error: { color: colors.error, fontSize: 13 },
  loading: { marginTop: 40 },
  empty: { color: colors.subtitle, fontSize: 14, textAlign: 'center', marginTop: 40 },
  list: { gap: 12 },
});
