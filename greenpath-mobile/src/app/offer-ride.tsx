// Driver: offer seats on a trip. Pick the car, where you're driving from and
// to, when you leave, and optionally women-only. Creates the trip via
// POST /api/trips; it then appears in "My trips" and in riders' searches.
import { useCallback, useMemo, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest, GeoPoint } from '../lib/api';
import { handleSafetyBlocked } from '../lib/safety';
import { formatDateTime, formatDistance, formatDuration } from '../lib/format';
import { colors, radii, softShadow } from '../lib/theme';
import ConnectedLocationInput from '../components/ui/connected-location-input';
import PrimaryButton from '../components/ui/primary-button';
import type { Vehicle } from './vehicles';

type CreatedTrip = {
  id: string;
  route_distance_meters: number | null;
  route_time_seconds: number | null;
};

// Same rule as the backend: 8+ seats is a shuttle, scheduled by admins.
const SHUTTLE_MIN_SEATS = 8;

// Quick departure choices — no native date picker needed in Expo Go.
function departureOptions(now: Date): Array<{ label: string; date: Date }> {
  const inMinutes = (m: number) => new Date(now.getTime() + m * 60 * 1000);
  const tomorrowAt = (h: number, m: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const todayAt = (h: number, m: number) => {
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    return d;
  };

  const options = [
    { label: 'In 30 min', date: inMinutes(30) },
    { label: 'In 1 hour', date: inMinutes(60) },
    { label: 'In 2 hours', date: inMinutes(120) },
  ];
  // Evening return trip today, if it's still ahead.
  if (todayAt(17, 30).getTime() > inMinutes(15).getTime()) {
    options.push({ label: 'Today 5:30 PM', date: todayAt(17, 30) });
  }
  options.push(
    { label: 'Tomorrow 7:30 AM', date: tomorrowAt(7, 30) },
    { label: 'Tomorrow 8:00 AM', date: tomorrowAt(8, 0) },
    { label: 'Tomorrow 5:30 PM', date: tomorrowAt(17, 30) },
  );
  return options;
}

export default function OfferRideScreen() {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [origin, setOrigin] = useState<GeoPoint | null>(null);
  const [destination, setDestination] = useState<GeoPoint | null>(null);
  const [departureIndex, setDepartureIndex] = useState(1);
  const [womenOnly, setWomenOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<CreatedTrip | null>(null);

  // Recomputed when the screen opens, so "In 30 min" is always from now.
  const [openedAt, setOpenedAt] = useState(() => new Date());
  const options = useMemo(() => departureOptions(openedAt), [openedAt]);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }
    const result = await apiRequest<{ vehicles: Vehicle[] }>('/api/vehicles/mine', { token });
    if (!result.ok) {
      // 403 = a rider account; offering seats needs a driver account.
      setError(result.status === 403 ? 'Only driver accounts can offer seats.' : result.message);
      setLoading(false);
      return;
    }
    const active = result.data.vehicles.filter((v) => v.is_active);
    if (active.length === 0) {
      router.replace('/vehicles?next=offer');
      return;
    }
    setVehicles(active);
    // Prefer a car you can actually offer (shuttles are admin-scheduled).
    setVehicleId((current) => current ?? (active.find((v) => v.capacity < SHUTTLE_MIN_SEATS) ?? active[0]).id);
    setOpenedAt(new Date());
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function publish() {
    const token = await getToken();
    if (!token || !vehicleId || !origin || !destination) return;
    setSaving(true);
    const result = await apiRequest<{ trip: CreatedTrip }>('/api/trips', {
      method: 'POST',
      token,
      body: {
        vehicleId,
        origin,
        destination,
        departureTime: options[departureIndex].date.toISOString(),
        womenOnly,
      },
    });
    setSaving(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      // Module 4: unverified email / women-only not approved -> offer the fix.
      if (handleSafetyBlocked(result)) return;
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setError('');
    setCreated(result.data.trip);
  }

  const selectedVehicle = vehicles.find((v) => v.id === vehicleId);
  const isShuttle = (selectedVehicle?.capacity ?? 0) >= SHUTTLE_MIN_SEATS;
  const ready = Boolean(vehicleId && origin && destination) && !isShuttle;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>Offer a ride</Text>
          </Animated.View>

          {loading ? (
            <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
          ) : created ? (
            <Animated.View entering={FadeInUp.duration(380)} style={styles.card}>
              <Ionicons name="checkmark-circle" size={40} color={colors.primaryMid} style={styles.center} />
              <Text style={styles.successTitle}>Your ride is live for booking</Text>
              <Text style={styles.successText}>
                {formatDateTime(options[departureIndex].date)} · {selectedVehicle?.plate}
                {created.route_distance_meters !== null
                  ? ` · ${formatDistance(created.route_distance_meters)}`
                  : ''}
                {created.route_time_seconds !== null ? ` · about ${formatDuration(created.route_time_seconds)}` : ''}
              </Text>
              <Text style={styles.successText}>Colleagues going your way can now find and book it.</Text>
              <PrimaryButton label="Open trip  →" onPress={() => router.replace(`/trip/${created.id}`)} />
              <PrimaryButton label="Go to My trips" variant="outline" onPress={() => router.replace('/driver-trips')} />
            </Animated.View>
          ) : vehicles.length === 0 ? (
            <Text style={styles.error}>{error || 'No vehicles found.'}</Text>
          ) : (
            <>
              <Animated.View entering={FadeInUp.duration(360)} style={styles.card}>
                <Text style={styles.sectionTitle}>Vehicle</Text>
                <View style={styles.chips}>
                  {vehicles.map((vehicle) => (
                    <Chip
                      key={vehicle.id}
                      label={`${vehicle.plate} · ${vehicle.capacity} seats`}
                      selected={vehicle.id === vehicleId}
                      onPress={() => setVehicleId(vehicle.id)}
                    />
                  ))}
                  <Chip label="+ Add" selected={false} onPress={() => router.push('/vehicles')} />
                </View>
                {isShuttle ? (
                  <View style={styles.shuttleNote}>
                    <Ionicons name="bus-outline" size={18} color={colors.primaryMid} />
                    <Text style={styles.shuttleNoteText}>
                      Vehicles with {SHUTTLE_MIN_SEATS}+ seats run as shuttles. The admin team schedules shuttle
                      trips in the dashboard, and they'll appear in your My trips to drive.
                    </Text>
                  </View>
                ) : null}
              </Animated.View>

              <Animated.View entering={FadeInUp.duration(360).delay(50)} style={styles.card}>
                <Text style={styles.sectionTitle}>Route</Text>
                <ConnectedLocationInput
                  origin={origin}
                  destination={destination}
                  onChangeOrigin={setOrigin}
                  onChangeDestination={setDestination}
                />
              </Animated.View>

              <Animated.View entering={FadeInUp.duration(360).delay(100)} style={styles.card}>
                <Text style={styles.sectionTitle}>Departure</Text>
                <View style={styles.chips}>
                  {options.map((option, index) => (
                    <Chip
                      key={option.label}
                      label={option.label}
                      selected={index === departureIndex}
                      onPress={() => setDepartureIndex(index)}
                    />
                  ))}
                </View>
                <Text style={styles.hint}>Leaves {formatDateTime(options[departureIndex].date)}</Text>
              </Animated.View>

              <Animated.View entering={FadeInUp.duration(360).delay(150)} style={[styles.card, styles.toggleRow]}>
                <View style={styles.flex}>
                  <Text style={styles.sectionTitle}>Women-only ride</Text>
                  <Text style={styles.hint}>
                    Only employees whose women-only access an admin approved can see and book it. You need that
                    approval too (Account › Safety settings).
                  </Text>
                </View>
                <Switch
                  value={womenOnly}
                  onValueChange={setWomenOnly}
                  trackColor={{ true: colors.primaryMid, false: colors.border }}
                  thumbColor="#FFFFFF"
                />
              </Animated.View>

              {error ? <Text style={styles.error}>{error}</Text> : null}

              <PrimaryButton
                label={saving ? 'Publishing…' : 'Publish ride  →'}
                onPress={publish}
                disabled={!ready || saving}
              />
              {!ready ? (
                <Text style={styles.hintCenter}>
                  {isShuttle
                    ? 'Pick a car with fewer than 8 seats to offer a carpool.'
                    : "Choose where you're leaving from and going to."}
                </Text>
              ) : null}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        Haptics.selectionAsync();
        onPress();
      }}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shuttleNote: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
    backgroundColor: colors.lightGreen,
    borderRadius: 14,
    padding: 12,
    marginTop: 12,
  },
  shuttleNoteText: { flex: 1, color: colors.primaryDark, fontSize: 13, lineHeight: 19 },
  screen: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  center: { alignSelf: 'center' },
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
  loading: { marginTop: 40 },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 16, gap: 12, ...softShadow },
  sectionTitle: { color: colors.primaryDark, fontSize: 15, fontWeight: '700' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 9,
    backgroundColor: colors.card,
  },
  chipSelected: { backgroundColor: colors.primaryMid, borderColor: colors.primaryMid },
  chipText: { color: colors.primaryDark, fontSize: 13, fontWeight: '700' },
  chipTextSelected: { color: '#FFFFFF' },
  hint: { color: colors.subtitle, fontSize: 12 },
  hintCenter: { color: colors.subtitle, fontSize: 12, textAlign: 'center' },
  toggleRow: { flexDirection: 'row', alignItems: 'center' },
  error: { color: colors.error, fontSize: 13 },
  successTitle: { color: colors.primaryDark, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  successText: { color: colors.subtitle, fontSize: 13, textAlign: 'center' },
});
