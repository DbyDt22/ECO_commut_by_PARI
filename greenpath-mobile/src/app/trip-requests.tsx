// Driver "Requests": who's booked on each of your upcoming trips, and who's
// waiting. Bookings are instant (first come, first seated); when a trip is
// full, extra people join a first-in-first-out waitlist and move up
// automatically if someone cancels. So the "requests" are those waiting.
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
import { colors, radii, softShadow } from '../lib/theme';
import { seatsLabel } from '../lib/seats';

type DriverTrip = {
  id: string;
  status: string;
  departureTime: string;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsBooked: number;
  vehiclePlate: string;
};

type Passenger = {
  bookingId: string;
  riderName: string;
  status: 'confirmed' | 'waitlisted';
  seatNumber: number | null;
  seatNumbers?: number[];
  seatCount?: number;
  waitlistPosition: number | null;
  hasCustomStop: boolean;
};

type TripWithPassengers = DriverTrip & { passengers: Passenger[] };

function seatText(p: Passenger, capacity: number): string {
  const seats = p.seatNumbers?.length ? p.seatNumbers : p.seatNumber ? [p.seatNumber] : [];
  if (seats.length === 0) return 'Seat –';
  // Shuttles (8+ seats) use the seat-map labels, e.g. "2B".
  const text = capacity >= 8 ? seatsLabel(seats) : seats.join(', ');
  return `${seats.length > 1 ? 'Seats' : 'Seat'} ${text}`;
}

export default function TripRequestsScreen() {
  const [trips, setTrips] = useState<TripWithPassengers[]>([]);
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
      setLoading(false);
      return;
    }
    const upcoming = result.data.trips.filter((t) => t.status === 'scheduled' || t.status === 'in_progress');
    const withPassengers = await Promise.all(
      upcoming.map(async (trip) => {
        const p = await apiRequest<{ passengers: Passenger[] }>(`/api/trips/${trip.id}/passengers`, { token });
        return { ...trip, passengers: p.ok ? p.data.passengers : [] };
      }),
    );
    setTrips(withPassengers);
    setError('');
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const waitingTotal = trips.reduce((n, t) => n + t.passengers.filter((p) => p.status === 'waitlisted').length, 0);

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>Requests</Text>
          </Animated.View>

          <Text style={styles.subtitle}>
            Colleagues are seated first come, first served. When a trip is full they join the waitlist and move up
            automatically if someone cancels.
            {waitingTotal > 0 ? ` ${waitingTotal} waiting right now.` : ''}
          </Text>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {loading ? (
            <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
          ) : trips.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.empty}>No upcoming trips.</Text>
              <Pressable onPress={() => router.push('/offer-ride')}>
                <Text style={styles.link}>Publish a trip →</Text>
              </Pressable>
            </View>
          ) : (
            trips.map((trip, index) => {
              const seated = trip.passengers.filter((p) => p.status === 'confirmed');
              const waiting = trip.passengers.filter((p) => p.status === 'waitlisted');
              return (
                <Animated.View key={trip.id} entering={FadeInUp.duration(340).delay(index * 60)} style={styles.card}>
                  <Pressable onPress={() => router.push(`/trip/${trip.id}`)} style={styles.tripHeader}>
                    <View style={styles.flex}>
                      <Text style={styles.tripTitle} numberOfLines={1}>
                        {describePoint(trip.origin)} → {describePoint(trip.destination)}
                      </Text>
                      <Text style={styles.tripMeta}>
                        {formatDateTime(trip.departureTime)} · {trip.vehiclePlate}
                        {trip.status === 'in_progress' ? ' · LIVE' : ''}
                      </Text>
                    </View>
                    <View style={styles.seatChip}>
                      <Text style={styles.seatChipText}>
                        {trip.seatsBooked} / {trip.seatCapacity}
                      </Text>
                    </View>
                  </Pressable>

                  {trip.passengers.length === 0 ? (
                    <Text style={styles.none}>No bookings yet.</Text>
                  ) : null}

                  {seated.map((p) => (
                    <PersonRow
                      key={p.bookingId}
                      name={p.riderName}
                      detail={`${seatText(p, trip.seatCapacity)}${p.hasCustomStop ? ' · own pickup point' : ''}`}
                      tone="seated"
                    />
                  ))}
                  {waiting.map((p) => (
                    <PersonRow
                      key={p.bookingId}
                      name={p.riderName}
                      detail={`Waiting · #${p.waitlistPosition} in line${(p.seatCount ?? 1) > 1 ? ` · ${p.seatCount} seats` : ''}`}
                      tone="waiting"
                    />
                  ))}
                </Animated.View>
              );
            })
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function PersonRow({ name, detail, tone }: { name: string; detail: string; tone: 'seated' | 'waiting' }) {
  return (
    <View style={styles.person}>
      <View style={[styles.personAvatar, tone === 'waiting' && styles.personAvatarWaiting]}>
        <Text style={[styles.personInitial, tone === 'waiting' && styles.personInitialWaiting]}>
          {name.charAt(0).toUpperCase()}
        </Text>
      </View>
      <View style={styles.flex}>
        <Text style={styles.personName}>{name}</Text>
        <Text style={styles.personDetail}>{detail}</Text>
      </View>
      <Ionicons
        name={tone === 'seated' ? 'checkmark-circle' : 'time-outline'}
        size={20}
        color={tone === 'seated' ? colors.primaryMid : '#D99A00'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 60, gap: 14 },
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
  subtitle: { color: colors.subtitle, fontSize: 13, lineHeight: 19 },
  error: { color: colors.error, fontSize: 13 },
  loading: { marginTop: 40 },
  emptyBox: { alignItems: 'center', gap: 10, marginTop: 40 },
  empty: { color: colors.subtitle, fontSize: 14 },
  link: { color: colors.primaryMid, fontSize: 14, fontWeight: '700' },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 16, gap: 10, ...softShadow },
  tripHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tripTitle: { color: colors.primaryDark, fontSize: 15, fontWeight: '800' },
  tripMeta: { color: colors.subtitle, fontSize: 12, marginTop: 2 },
  seatChip: { backgroundColor: colors.lightGreen, borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 5 },
  seatChipText: { color: colors.primaryDark, fontSize: 12, fontWeight: '800' },
  none: { color: colors.subtitle, fontSize: 13 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  personAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  personAvatarWaiting: { backgroundColor: '#FFF4D6' },
  personInitial: { color: colors.primaryDark, fontSize: 14, fontWeight: '800' },
  personInitialWaiting: { color: '#8A6100' },
  personName: { color: colors.text, fontSize: 14, fontWeight: '700' },
  personDetail: { color: colors.subtitle, fontSize: 12, marginTop: 1 },
});
