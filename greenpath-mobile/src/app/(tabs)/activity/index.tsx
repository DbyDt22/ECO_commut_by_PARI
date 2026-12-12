import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeInUp, Layout } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { getToken } from '../../../lib/auth-token';
import { apiRequest } from '../../../lib/api';
import { formatDateTime } from '../../../lib/format';
import { colors, radii, spacing } from '../../../lib/theme';
import ListRow from '../../../components/ui/list-row';
import SegmentedPill from '../../../components/ui/segmented-pill';
import { seatsLabel } from '../../../lib/seats';

type Booking = {
  id: string;
  status: 'confirmed' | 'waitlisted' | 'cancelled' | string;
  seatNumber: number | null;
  seatNumbers?: number[];
  seatCount?: number;
  createdAt: string;
  trip: {
    id: string;
    departureTime: string;
    status?: string;
    vehiclePlate: string;
    vehicleModel: string;
    seatCapacity?: number;
  };
};

export default function ActivityScreen() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const token = await getToken();

    if (!token) {
      router.replace('/');
      return;
    }

    const result = await apiRequest<{ bookings: Booking[] }>(
      '/api/bookings/mine',
      { token }
    );

    if (!result.ok) {
      setError(result.message);
      setLoading(false);
      return;
    }

    setError('');
    setBookings(result.data.bookings);
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function handleCancel(bookingId: string) {
    const token = await getToken();
    if (!token) return;

    setCancellingId(bookingId);
    const result = await apiRequest<{ message: string }>(
      `/api/bookings/${bookingId}/cancel`,
      { method: 'POST', token }
    );
    setCancellingId(null);

    if (result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      load();
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.message);
    }
  }

  const now = Date.now();
  const filtered = bookings.filter((b) => {
    // A trip that's running right now is never "past", even though its
    // departure time has gone by.
    const live = b.trip.status === 'in_progress';
    const isPast =
      b.status === 'cancelled' ||
      b.trip.status === 'completed' ||
      (!live && new Date(b.trip.departureTime).getTime() < now);
    return tab === 'upcoming' ? !isPast : isPast;
  });

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />

      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <Animated.View entering={FadeInDown.duration(400)} style={styles.headingRow}>
            <Text style={styles.heading}>My Bookings</Text>
          </Animated.View>

          <Animated.View
            entering={FadeInUp.duration(380).delay(60)}
            style={styles.toggleRow}
          >
            <SegmentedPill
              label="Upcoming"
              selected={tab === 'upcoming'}
              onPress={() => setTab('upcoming')}
            />
            <SegmentedPill
              label="Past"
              selected={tab === 'past'}
              onPress={() => setTab('past')}
            />
          </Animated.View>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          {loading ? (
            <ActivityIndicator
              size="large"
              color={colors.primaryMid}
              style={styles.loading}
            />
          ) : filtered.length === 0 ? (
            <Animated.View entering={FadeInUp.duration(400)} style={styles.emptyState}>
              <Text style={styles.emptyTitle}>
                {tab === 'upcoming' ? 'No upcoming rides' : 'No past rides yet'}
              </Text>
              {tab === 'upcoming' ? (
                <Pressable onPress={() => router.push('/(tabs)/services')}>
                  <Text style={styles.emptyCta}>Find a ride →</Text>
                </Pressable>
              ) : null}
            </Animated.View>
          ) : (
            <View style={styles.cardList}>
              {filtered.map((booking, index) => (
                <Animated.View
                  key={booking.id}
                  entering={FadeInUp.duration(360).delay(index * 70)}
                  layout={Layout}
                >
                  <ListRow
                    icon="🎟"
                    iconTone={booking.status === 'cancelled' ? 'tint' : 'gradient'}
                    title={`${booking.trip.vehicleModel || 'Shuttle'} · ${booking.trip.vehiclePlate}`}
                    subtitle={`${formatDateTime(booking.trip.departureTime)} · ${statusLabel(
                      booking
                    )}${booking.trip.status === 'in_progress' ? ' · LIVE — tap to track' : ''}`}
                    showChevron={booking.status === 'confirmed'}
                    onPress={
                      booking.status === 'confirmed'
                        ? () => router.push(`/trip/${booking.trip.id}`)
                        : undefined
                    }
                    trailing={
                      tab === 'upcoming' &&
                      booking.status !== 'cancelled' &&
                      booking.trip.status !== 'in_progress' ? (
                        <Pressable
                          hitSlop={8}
                          onPress={() => handleCancel(booking.id)}
                          disabled={cancellingId === booking.id}
                        >
                          <Text style={styles.cancelText}>
                            {cancellingId === booking.id ? '...' : 'Cancel'}
                          </Text>
                        </Pressable>
                      ) : undefined
                    }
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

function statusLabel(booking: Booking): string {
  const count = booking.seatCount ?? 1;
  if (booking.status === 'waitlisted') return count > 1 ? `Waitlisted · ${count} seats` : 'Waitlisted';
  if (booking.status === 'cancelled') return 'Cancelled';
  const seats = booking.seatNumbers?.length ? booking.seatNumbers : booking.seatNumber ? [booking.seatNumber] : [];
  if (seats.length === 0) return 'Confirmed';
  // Shuttles (8+ seats) use the seat-map labels, e.g. "2B".
  const text = (booking.trip.seatCapacity ?? 0) >= 8 ? seatsLabel(seats) : seats.join(', ');
  return `${seats.length > 1 ? 'Seats' : 'Seat'} ${text}`;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  safeArea: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingBottom: 130,
  },
  headingRow: {
    marginTop: 12,
  },
  heading: {
    color: colors.primaryDark,
    fontSize: 24,
    fontWeight: '700',
  },
  toggleRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
    marginBottom: 20,
  },
  errorText: {
    color: colors.error,
    fontSize: 13,
    marginBottom: 14,
  },
  loading: {
    marginTop: 40,
  },
  emptyState: {
    alignItems: 'center',
    marginTop: 60,
    gap: 10,
  },
  emptyTitle: {
    color: colors.subtitle,
    fontSize: 14,
    fontWeight: '600',
  },
  emptyCta: {
    color: colors.primaryMid,
    fontSize: 14,
    fontWeight: '700',
  },
  cardList: {
    gap: 12,
  },
  cancelText: {
    color: colors.error,
    fontSize: 13,
    fontWeight: '700',
    paddingHorizontal: 4,
  },
});
