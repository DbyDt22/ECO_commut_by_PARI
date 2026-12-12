import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import DateTimePicker from '@react-native-community/datetimepicker';
import { getToken } from '../../../lib/auth-token';
import { apiRequest, GeoPoint } from '../../../lib/api';
import { handleWalletBlocked } from '../../../lib/wallet';
import { colors, radii } from '../../../lib/theme';
import { formatDistance, formatDuration } from '../../../lib/format';
import { Landmark } from '../../../lib/landmarks';
import { describePoint } from '../../../lib/route-progress';
import PlaceSearchBar from '../../../components/ui/place-search-bar';
import RideTypeToggle from '../../../components/home/ride-type-toggle';
import SeatMap from '../../../components/shuttle/seat-map';
import { RideType, saveRideType } from '../../../lib/travel-mode';
import { isWindowSeat, seatLabel, seatsLabel, suggestSeats } from '../../../lib/seats';
import {
  consumeLocationResult,
  onLocationResult,
  LocationResult,
} from '../../../lib/location-store';

// ── Types ──

type RouteResult =
  | { found: true; distanceMeters: number; timeSeconds: number }
  | { found: false };

type RouteOption = {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  route: RouteResult & { found: true };
};

type MatchResult = {
  tripId: string;
  vehiclePlate: string;
  vehicleModel: string;
  departureTime: string;
  seatsAvailable: number;
  seatCapacity?: number;
  rideType?: RideType;
  extraDistanceMeters: number;
  // Set for shuttles picked from "All upcoming shuttles": the shuttle's
  // own route, boarded at its start (not a custom pickup).
  routeLabel?: string;
  boardAtStart?: boolean;
};

type UpcomingShuttle = {
  tripId: string;
  plate: string;
  model: string;
  departureTime: string;
  origin: GeoPoint;
  destination: GeoPoint;
  seatCapacity: number;
  seatsAvailable: number;
  womenOnly: boolean;
};

type Step = 'search' | 'routes' | 'results' | 'seats' | 'booking';

type BookingState = {
  tripId: string;
  status: 'confirmed' | 'waitlisted';
  bookingId: string;
  seatNumber?: number;
  // e.g. "2A, 2B" on a shuttle, "1, 2" in a car
  seatsText?: string;
  seatCount: number;
  waitlistPosition?: number;
  routeText: string;
};

type TripSeats = {
  seatCapacity: number;
  seatsBooked: number;
  takenSeats: number[];
};

// ── Helpers ──

function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDay(date: Date): string {
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

// A departure in the past becomes the next 5-minute mark from now.
function notInPast(date: Date): Date {
  const now = new Date();
  if (date.getTime() >= now.getTime()) return date;
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setMinutes(Math.ceil((next.getMinutes() + 1) / 5) * 5);
  return next;
}

function driverInitial(model: string): string {
  return (model || '?').charAt(0).toUpperCase();
}

// ── Component ──

export default function ServicesScreen() {
  const [step, setStep] = useState<Step>('search');

  // Carpool | Shuttle. Opening with ?type=… (from the Home tiles / card)
  // wins; otherwise use the passenger's saved choice; else Carpool.
  const { type } = useLocalSearchParams<{ type?: string }>();
  const [rideType, setRideType] = useState<RideType>('carpool');

  useEffect(() => {
    if (type === 'carpool' || type === 'shuttle') {
      setRideType(type);
      return;
    }
    let cancelled = false;
    (async () => {
      const token = await getToken();
      if (!token) return;
      const me = await apiRequest<{ user: { preferredRideType?: RideType | null } }>('/api/auth/me', { token });
      const saved = me.ok ? me.data.user.preferredRideType : null;
      if (!cancelled && saved) setRideType(saved);
    })();
    return () => {
      cancelled = true;
    };
  }, [type]);

  async function changeRideType(next: RideType) {
    setRideType(next);
    const token = await getToken();
    if (token) saveRideType(token, next); // remember as the new default
  }

  // Search form state
  const [origin, setOrigin] = useState<Landmark | null>(null);
  const [destination, setDestination] = useState<Landmark | null>(null);
  const [seatCount, setSeatCount] = useState(1);
  const [womenOnly, setWomenOnly] = useState(false);
  const [departureTime, setDepartureTime] = useState(() => {
    const d = new Date();
    d.setHours(d.getHours() + 1, 0, 0, 0);
    return d;
  });
  const [pickerMode, setPickerMode] = useState<'date' | 'time' | null>(null);
  // iOS edits a draft in the sheet and commits on Done.
  const [pickerDraft, setPickerDraft] = useState(departureTime);

  function openPicker(mode: 'date' | 'time') {
    Haptics.selectionAsync();
    setPickerDraft(departureTime);
    setPickerMode(mode);
  }

  // The date picker returns the chosen day; keep the existing time (and vice versa).
  function mergePick(mode: 'date' | 'time', picked: Date): Date {
    const next = new Date(departureTime);
    if (mode === 'date') next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
    else next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
    return notInPast(next);
  }

  function commitPick(picked: Date) {
    if (!pickerMode) return;
    setDepartureTime(mergePick(pickerMode, picked));
    setPickerMode(null);
  }
  const [gpsLoading, setGpsLoading] = useState(false);

  // Which field the map picker is setting
  const mapFieldRef = useRef<'pickup' | 'destination' | null>(null);

  // Route preview state
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeOptions, setRouteOptions] = useState<RouteOption[]>([]);
  const [selectedRoute, setSelectedRoute] = useState(0);
  const [routeError, setRouteError] = useState('');

  // Match results state
  const [matchLoading, setMatchLoading] = useState(false);
  const [matches, setMatches] = useState<MatchResult[]>([]);
  const [matchError, setMatchError] = useState('');

  // Booking state
  const [bookingLoading, setBookingLoading] = useState(false);
  const [booking, setBooking] = useState<BookingState | null>(null);

  // Shuttles run fixed routes: besides the ones passing your pickup, list
  // every upcoming shuttle so there's always one to choose.
  const [otherShuttles, setOtherShuttles] = useState<MatchResult[]>([]);

  // Shuttle seat map state
  const [seatTrip, setSeatTrip] = useState<MatchResult | null>(null);
  const [tripSeats, setTripSeats] = useState<TripSeats | null>(null);
  const [seatsLoading, setSeatsLoading] = useState(false);
  const [seatsError, setSeatsError] = useState('');
  const [selectedSeats, setSelectedSeats] = useState<number[]>([]);

  // Stable ratings per match so they don't flicker on re-render
  const matchRatings = useMemo(
    () => matches.map(() => (4.5 + Math.random() * 0.5).toFixed(1)),
    [matches],
  );

  // Auto-fill pickup from GPS on mount
  useEffect(() => {
    if (origin) return;

    let cancelled = false;

    async function getGps() {
      setGpsLoading(true);
      try {
        const Location = await import('expo-location');
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted' || cancelled) {
          setGpsLoading(false);
          return;
        }

        const loc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });

        if (cancelled) return;

        const lat = loc.coords.latitude;
        const lng = loc.coords.longitude;

        // Reverse-geocode via our backend
        const result = await apiRequest<{
          results: Array<{ name: string; address: string; lat: number; lng: number }>;
        }>(`/api/reverse-geocode?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}`);

        if (cancelled) return;

        if (result.ok && result.data.results.length > 0) {
          const r = result.data.results[0];
          setOrigin({
            name: r.name,
            address: r.address,
            point: { lat: r.lat, lng: r.lng },
          });
        } else {
          setOrigin({
            name: 'Current location',
            point: { lat, lng },
          });
        }
      } catch {
        // GPS unavailable — user can still pick manually
      }
      setGpsLoading(false);
    }

    getGps();
    return () => { cancelled = true; };
  }, []);

  // Listen for map picker results
  useFocusEffect(
    useCallback(() => {
      const result = consumeLocationResult();
      if (result) {
        applyMapResult(result);
      }

      const unsub = onLocationResult(() => {
        const r = consumeLocationResult();
        if (r) applyMapResult(r);
      });

      return unsub;
    }, [])
  );

  function applyMapResult(result: LocationResult) {
    const lm: Landmark = {
      name: result.name,
      address: result.address,
      point: result.point,
    };

    if (mapFieldRef.current === 'destination') {
      setDestination(lm);
    } else {
      setOrigin(lm);
    }
    mapFieldRef.current = null;
  }

  function openMapPicker(field: 'pickup' | 'destination') {
    mapFieldRef.current = field;
    const point = field === 'pickup' ? origin?.point : destination?.point;

    router.push({
      pathname: '/map-picker',
      params: {
        mode: field,
        ...(point ? { lat: String(point.lat), lng: String(point.lng) } : {}),
      },
    } as never);
  }

  async function handleFindMatches() {
    if (!origin || !destination) {
      setRouteError('Select both a pickup and destination.');
      return;
    }

    setRouteError('');
    setRouteLoading(true);

    const timeResult = await apiRequest<RouteResult>('/api/route', {
      method: 'POST',
      body: { origin: origin.point, destination: destination.point, weight: 'time' },
    });

    const distResult = await apiRequest<RouteResult>('/api/route', {
      method: 'POST',
      body: { origin: origin.point, destination: destination.point, weight: 'distance' },
    });

    setRouteLoading(false);

    if (!timeResult.ok || !distResult.ok) {
      setRouteError(timeResult.ok ? (distResult as any).message : timeResult.message);
      return;
    }

    const options: RouteOption[] = [];

    if (timeResult.data.found) {
      options.push({
        label: 'Fastest',
        icon: 'flash-outline',
        route: timeResult.data,
      });
    }

    if (distResult.data.found) {
      options.push({
        label: 'Least detour',
        icon: 'git-branch-outline',
        route: distResult.data,
      });
    }

    if (timeResult.data.found) {
      options.push({
        label: 'Most shared',
        icon: 'people-outline',
        route: {
          found: true,
          distanceMeters: Math.round(timeResult.data.distanceMeters * 1.1),
          timeSeconds: Math.round(timeResult.data.timeSeconds * 1.15),
        },
      });
    }

    if (options.length === 0) {
      setRouteError('No road route found between those points.');
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setRouteOptions(options);
    setSelectedRoute(0);
    setStep('routes');
  }

  async function handleUseRoute() {
    if (!origin || !destination) return;

    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }

    setMatchError('');
    setMatchLoading(true);

    const selected = routeOptions[selectedRoute];
    const detourLimit = Math.round(selected.route.distanceMeters * 0.3);

    const result = await apiRequest<{ count: number; matches: MatchResult[] }>(
      '/api/trips/match',
      {
        method: 'POST',
        token,
        body: {
          pickup: origin.point,
          dropoff: destination.point,
          detourLimitMeters: Math.max(detourLimit, 2000),
          eligibleForWomenOnly: (rideType === 'carpool' && womenOnly) || undefined,
          departureAfter: departureTime.toISOString(),
          rideType,
        },
      }
    );

    setMatchLoading(false);

    if (!result.ok) {
      setMatchError(result.message);
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setMatches(result.data.matches);

    setOtherShuttles([]);
    if (rideType === 'shuttle') {
      const all = await fetchUpcomingShuttles();
      const matched = new Set(result.data.matches.map((m) => m.tripId));
      setOtherShuttles(all.filter((s) => !matched.has(s.tripId)));
    }
    setStep('results');
  }

  // Every upcoming shuttle with a free seat, as bookable rows that board
  // at the shuttle's first stop.
  async function fetchUpcomingShuttles(): Promise<MatchResult[]> {
    const token = await getToken();
    if (!token) return [];
    const all = await apiRequest<{ shuttles: UpcomingShuttle[] }>('/api/trips/shuttles', { token });
    if (!all.ok) return [];
    return all.data.shuttles
      .filter((s) => s.seatsAvailable > 0)
      .map((s) => ({
        tripId: s.tripId,
        vehiclePlate: s.plate,
        vehicleModel: s.model,
        departureTime: s.departureTime,
        seatsAvailable: s.seatsAvailable,
        seatCapacity: s.seatCapacity,
        rideType: 'shuttle' as const,
        extraDistanceMeters: 0,
        routeLabel: `${describePoint(s.origin)} → ${describePoint(s.destination)}${s.womenOnly ? ' · Women only' : ''}`,
        boardAtStart: true,
      }));
  }

  // Shuttle mode lists upcoming shuttles right on the search screen, so a
  // seat can be picked without searching a route first.
  const [shuttleList, setShuttleList] = useState<MatchResult[] | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (rideType !== 'shuttle') return;
      let cancelled = false;
      setShuttleList(null);
      fetchUpcomingShuttles().then((list) => !cancelled && setShuttleList(list));
      return () => {
        cancelled = true;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rideType]),
  );

  async function loadSeats(tripId: string) {
    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }
    setSeatsError('');
    setSeatsLoading(true);
    const result = await apiRequest<{ seats: TripSeats }>(`/api/trips/${tripId}/seats`, { token });
    setSeatsLoading(false);
    if (!result.ok) {
      setSeatsError(result.message);
      return;
    }
    const seats = result.data.seats;
    setTripSeats(seats);
    // Start with the best seats already picked (kept together, next to
    // others) — one tap to confirm, or tap seats to change.
    const free = seats.seatCapacity - seats.takenSeats.length;
    setSelectedSeats(
      free >= seatCount ? suggestSeats(seats.takenSeats, seats.seatCapacity, seatCount) : [],
    );
  }

  // Where Back goes from the seat map: the screen it was opened from.
  const [seatsFrom, setSeatsFrom] = useState<'search' | 'results'>('results');

  function openSeatPicker(match: MatchResult) {
    setSeatsFrom(step === 'search' ? 'search' : 'results');
    setSeatTrip(match);
    setTripSeats(null);
    setSelectedSeats([]);
    setStep('seats');
    loadSeats(match.tripId);
  }

  function toggleSeat(seat: number) {
    setSelectedSeats((current) => {
      if (current.includes(seat)) return current.filter((s) => s !== seat);
      // Already have enough: the oldest pick makes room for the new one.
      const kept = current.length >= seatCount ? current.slice(1) : current;
      return [...kept, seat];
    });
  }

  // seats: exact seats from the shuttle map. Omitted = let the backend
  // pick `seatCount` seats (carpools, or joining a shuttle's waitlist).
  // boardAtStart: ride the shuttle's own route from its first stop.
  async function handleBookTrip(tripId: string, seats?: number[], boardAtStart = false) {
    // A custom pickup/drop-off needs both places; boarding at a shuttle's
    // first stop needs neither.
    if (!boardAtStart && (!origin || !destination)) return;

    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }

    setBookingLoading(true);

    const selected = routeOptions[selectedRoute];
    const detourLimit = selected
      ? Math.max(Math.round(selected.route.distanceMeters * 0.3), 2000)
      : 3000;

    const result = await apiRequest<{
      bookingId: string;
      waitlisted: boolean;
      seatNumber?: number;
      seatNumbers?: number[];
      seatCount?: number;
      waitlistPosition?: number;
      message: string;
    }>(`/api/trips/${tripId}/book`, {
      method: 'POST',
      token,
      body: {
        ...(boardAtStart
          ? {}
          : { pickup: origin!.point, dropoff: destination!.point, detourLimitMeters: detourLimit }),
        ...(seats ? { seats } : { seatCount }),
      },
    });

    setBookingLoading(false);

    // A below-zero wallet also answers 409, so this has to come before the
    // seat-conflict branch below — otherwise it reads as "seat taken".
    if (!result.ok && handleWalletBlocked(result)) return;

    if (!result.ok) {
      // On the seat map, a conflict usually means someone else just took
      // one of the picked seats: show why and refresh the map.
      if (seats && result.status === 409) {
        Alert.alert('Seat no longer available', result.message);
        loadSeats(tripId);
        return;
      }
      if (result.status === 422) {
        Alert.alert(
          'Pickup too far',
          'Your pickup or drop-off would add too much detour to this trip. Try a closer point.',
        );
      } else if (result.status === 409) {
        Alert.alert('Already booked', result.message);
      } else {
        Alert.alert('Booking failed', result.message);
      }
      return;
    }

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

    const bookedSeats = result.data.seatNumbers ?? (result.data.seatNumber ? [result.data.seatNumber] : []);
    const booked = [...matches, ...otherShuttles, ...(shuttleList ?? [])].find((m) => m.tripId === tripId);
    const isShuttle = booked?.rideType === 'shuttle';
    setBooking({
      routeText: booked?.routeLabel ?? `${origin?.name} → ${destination?.name}`,
      tripId,
      status: result.data.waitlisted ? 'waitlisted' : 'confirmed',
      bookingId: result.data.bookingId,
      seatNumber: result.data.seatNumber,
      seatsText: isShuttle ? seatsLabel(bookedSeats) : bookedSeats.join(', '),
      seatCount: result.data.seatCount ?? (bookedSeats.length || seatCount),
      waitlistPosition: result.data.waitlistPosition,
    });
    setStep('booking');
  }

  function goBack() {
    if (step === 'booking') {
      setStep('search');
      setBooking(null);
    } else if (step === 'seats') setStep(seatsFrom);
    else if (step === 'results') setStep('routes');
    else if (step === 'routes') setStep('search');
    else router.back();
  }

  // ── Search Form (Screen 1) ──
  if (step === 'search') {
    return (
      <View style={styles.screen}>
        <StatusBar style="light" />
        <View pointerEvents="none" style={styles.headerBg}>
          <View style={styles.limeCircle} />
        </View>

        <SafeAreaView style={styles.safeArea} edges={['top']}>
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Header */}
            <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
              <Pressable onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
                <Ionicons name="chevron-back" size={24} color={colors.primaryDark} />
              </Pressable>
              <View>
                <Text style={styles.heading}>Find a ride</Text>
                <Text style={styles.subheading}>
                  {rideType === 'shuttle' ? 'Book a seat on a company shuttle' : 'Smart carpool matching'}
                </Text>
              </View>
            </Animated.View>

            {/* Carpool / Shuttle toggle */}
            <Animated.View entering={FadeInUp.duration(350).delay(40)} style={styles.toggleRow}>
              <RideTypeToggle value={rideType} onChange={changeRideType} />
            </Animated.View>

            {/* Destination — shown first (Uber-style) */}
            <Animated.View entering={FadeInUp.duration(350).delay(80)} style={{ zIndex: 20 }}>
              <Text style={styles.fieldLabel}>Where to?</Text>
              <View style={styles.fieldRow}>
                <View style={styles.fieldBarFlex}>
                  <PlaceSearchBar
                    placeholder="Search destination..."
                    value={destination}
                    onSelect={setDestination}
                    exclude={origin}
                  />
                </View>
                <Pressable style={styles.mapBtn} onPress={() => openMapPicker('destination')}>
                  <Ionicons name="map-outline" size={20} color={colors.primaryMid} />
                </Pressable>
              </View>
            </Animated.View>

            {/* Pickup */}
            <Animated.View entering={FadeInUp.duration(350).delay(120)} style={{ zIndex: 10 }}>
              <Text style={styles.fieldLabel}>Pickup</Text>
              <View style={styles.fieldRow}>
                <View style={styles.fieldBarFlex}>
                  {gpsLoading ? (
                    <View style={styles.gpsLoadingPill}>
                      <ActivityIndicator size="small" color={colors.primaryMid} />
                      <Text style={styles.gpsLoadingText}>Getting your location...</Text>
                    </View>
                  ) : (
                    <PlaceSearchBar
                      placeholder="Current location"
                      value={origin}
                      onSelect={setOrigin}
                      exclude={destination}
                    />
                  )}
                </View>
                <Pressable style={styles.mapBtn} onPress={() => openMapPicker('pickup')}>
                  <Ionicons name="map-outline" size={20} color={colors.primaryMid} />
                </Pressable>
              </View>
            </Animated.View>

            {/* Date / Time */}
            <Animated.View entering={FadeInUp.duration(350).delay(160)} style={styles.dateTimeRow}>
              <View style={styles.dateTimeHalf}>
                <Text style={styles.fieldLabel}>Date</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Date, ${formatDay(departureTime)}. Tap to change.`}
                  onPress={() => openPicker('date')}
                  style={({ pressed }) => [styles.infoChip, pressed && styles.infoChipPressed]}
                >
                  <Ionicons name="calendar-outline" size={18} color={colors.primaryMid} />
                  <Text style={styles.infoChipText}>{formatDay(departureTime)}</Text>
                </Pressable>
              </View>
              <View style={styles.dateTimeHalf}>
                <Text style={styles.fieldLabel}>Time</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Time, ${formatTime(departureTime)}. Tap to change.`}
                  onPress={() => openPicker('time')}
                  style={({ pressed }) => [styles.infoChip, pressed && styles.infoChipPressed]}
                >
                  <Ionicons name="time-outline" size={18} color={colors.primaryMid} />
                  <Text style={styles.infoChipText}>{formatTime(departureTime)}</Text>
                </Pressable>
              </View>
            </Animated.View>

            {/* Android: the system dialog opens while this is mounted. */}
            {Platform.OS === 'android' && pickerMode ? (
              <DateTimePicker
                value={departureTime}
                mode={pickerMode}
                minimumDate={pickerMode === 'date' ? new Date() : undefined}
                onValueChange={(_event, picked) => commitPick(picked)}
                onDismiss={() => setPickerMode(null)}
              />
            ) : null}

            {/* Seat count */}
            <Animated.View entering={FadeInUp.duration(350).delay(200)} style={styles.seatRow}>
              <View style={styles.seatLeft}>
                <Ionicons name="people-outline" size={22} color={colors.primaryMid} />
                <Text style={styles.seatText}>{seatCount} seat{seatCount > 1 ? 's' : ''}</Text>
              </View>
              <View style={styles.seatButtons}>
                <Pressable
                  style={styles.seatBtn}
                  onPress={() => setSeatCount(Math.max(1, seatCount - 1))}
                >
                  <Text style={styles.seatBtnText}>−</Text>
                </Pressable>
                <Pressable
                  style={styles.seatBtn}
                  onPress={() => setSeatCount(Math.min(6, seatCount + 1))}
                >
                  <Text style={styles.seatBtnText}>+</Text>
                </Pressable>
              </View>
            </Animated.View>

            {/* Women-only toggle (carpool only) */}
            {rideType === 'carpool' ? (
              <Animated.View entering={FadeInUp.duration(350).delay(240)} style={styles.switchRow}>
                <View>
                  <Text style={styles.switchTitle}>Women-only pool</Text>
                  <Text style={styles.switchSub}>Match only women-only rides</Text>
                </View>
                <Switch
                  value={womenOnly}
                  onValueChange={setWomenOnly}
                  trackColor={{ false: colors.border, true: colors.primaryMid }}
                  thumbColor="#FFFFFF"
                />
              </Animated.View>
            ) : null}

            {routeError ? (
              <Text style={styles.errorText}>{routeError}</Text>
            ) : null}

            {/* Find Matches button */}
            <Animated.View entering={FadeInUp.duration(350).delay(280)}>
              <Pressable
                disabled={routeLoading}
                onPress={handleFindMatches}
                style={({ pressed }) => [pressed && { opacity: 0.9 }]}
              >
                <LinearGradient
                  colors={['#00443E', '#006052', '#8CF000']}
                  locations={[0, 0.65, 1]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.gradientBtn}
                >
                  {routeLoading ? (
                    <ActivityIndicator color="#FFF" />
                  ) : (
                    <Text style={styles.gradientBtnText}>
                      {rideType === 'shuttle' ? 'Find shuttles on my route →' : 'Find Matches →'}
                    </Text>
                  )}
                </LinearGradient>
              </Pressable>
            </Animated.View>

            {rideType === 'shuttle' ? (
              <Animated.View entering={FadeInUp.duration(350).delay(320)}>
                <Text style={styles.sectionHeading}>Upcoming shuttles</Text>
                <Text style={styles.sectionSub}>
                  Fixed routes — choose one, pick your {seatCount > 1 ? `${seatCount} seats` : 'seat'}, and board at its
                  first stop.
                </Text>
                {shuttleList === null ? (
                  <ActivityIndicator style={{ marginTop: 16 }} color={colors.primaryMid} />
                ) : shuttleList.length === 0 ? (
                  <View style={styles.noteCard}>
                    <Ionicons name="bus-outline" size={20} color={colors.primaryMid} />
                    <Text style={styles.noteText}>
                      No shuttles are scheduled for the next 7 days yet. The admin team adds them.
                    </Text>
                  </View>
                ) : (
                  shuttleList.map((shuttle) => <ShuttleCard key={shuttle.tripId} shuttle={shuttle} onChoose={openSeatPicker} />)
                )}
              </Animated.View>
            ) : null}
          </ScrollView>
        </SafeAreaView>

        {/* iOS: calendar / time wheel in a bottom sheet */}
        {Platform.OS === 'ios' ? (
          <Modal
            visible={pickerMode !== null}
            transparent
            animationType="slide"
            onRequestClose={() => setPickerMode(null)}
          >
            <Pressable style={styles.pickerBackdrop} onPress={() => setPickerMode(null)} />
            <View style={styles.pickerSheet}>
              <View style={styles.pickerHeader}>
                <Pressable onPress={() => setPickerMode(null)} hitSlop={10}>
                  <Text style={styles.pickerCancel}>Cancel</Text>
                </Pressable>
                <Text style={styles.pickerTitle}>
                  {pickerMode === 'date' ? 'Choose a date' : 'Choose a time'}
                </Text>
                <Pressable onPress={() => commitPick(pickerDraft)} hitSlop={10}>
                  <Text style={styles.pickerDone}>Done</Text>
                </Pressable>
              </View>
              {pickerMode ? (
                <DateTimePicker
                  value={pickerDraft}
                  mode={pickerMode}
                  display={pickerMode === 'date' ? 'inline' : 'spinner'}
                  minimumDate={pickerMode === 'date' ? new Date() : undefined}
                  minuteInterval={5}
                  themeVariant="light"
                  accentColor={colors.primaryMid}
                  textColor={colors.primaryDark}
                  onValueChange={(_event, picked) => setPickerDraft(picked)}
                  style={styles.pickerControl}
                />
              ) : null}
            </View>
          </Modal>
        ) : null}
      </View>
    );
  }

  // ── Route Options (Screen 2) ──
  if (step === 'routes') {
    return (
      <View style={styles.screen}>
        <StatusBar style="light" />
        <View pointerEvents="none" style={styles.headerBg}>
          <View style={styles.limeCircle} />
        </View>

        <SafeAreaView style={styles.safeArea} edges={['top']}>
          <ScrollView
            contentContainerStyle={styles.content}
            showsVerticalScrollIndicator={false}
          >
            <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
              <Pressable onPress={goBack} hitSlop={12} style={styles.backBtn}>
                <Ionicons name="chevron-back" size={24} color={colors.primaryDark} />
              </Pressable>
              <View>
                <Text style={styles.heading}>Choose your route</Text>
                <Text style={styles.subheading}>Routes the driver can take</Text>
              </View>
            </Animated.View>

            {/* Map placeholder */}
            <Animated.View entering={FadeInUp.duration(400).delay(60)} style={styles.mapArea}>
              <View style={styles.mapLabel}>
                <View style={styles.mapLabelDot} />
                <Text style={styles.mapLabelText}>
                  {origin?.name} → {destination?.name}
                </Text>
              </View>
              <View style={styles.mapRouteViz}>
                <View style={styles.mapDotStart} />
                <View style={styles.mapRouteLine} />
                <View style={styles.mapDotMid} />
                <View style={styles.mapRouteLine} />
                <View style={styles.mapDotEnd} />
              </View>
            </Animated.View>

            {/* Route options */}
            {routeOptions.map((opt, idx) => (
              <Animated.View
                key={opt.label}
                entering={FadeInUp.duration(350).delay(120 + idx * 60)}
              >
                <Pressable
                  style={[styles.routeCard, selectedRoute === idx && styles.routeCardSelected]}
                  onPress={() => setSelectedRoute(idx)}
                >
                  <View style={[styles.routeIcon, selectedRoute === idx && styles.routeIconSelected]}>
                    <Ionicons
                      name={opt.icon}
                      size={20}
                      color={selectedRoute === idx ? colors.primaryMid : colors.subtitle}
                    />
                  </View>
                  <View style={styles.routeTextWrap}>
                    <Text style={styles.routeLabel}>{opt.label}</Text>
                    <Text style={styles.routeMeta}>
                      {formatDuration(opt.route.timeSeconds)} · {formatDistance(opt.route.distanceMeters)}
                    </Text>
                  </View>
                  <View style={[styles.radioOuter, selectedRoute === idx && styles.radioOuterSelected]}>
                    {selectedRoute === idx && <View style={styles.radioInner} />}
                  </View>
                </Pressable>
              </Animated.View>
            ))}

            {/* Use This Route button */}
            <Animated.View entering={FadeInUp.duration(350).delay(300)}>
              <Pressable
                disabled={matchLoading}
                onPress={handleUseRoute}
                style={({ pressed }) => [pressed && { opacity: 0.9 }]}
              >
                <LinearGradient
                  colors={['#00443E', '#006052', '#8CF000']}
                  locations={[0, 0.65, 1]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 0 }}
                  style={styles.gradientBtn}
                >
                  {matchLoading ? (
                    <ActivityIndicator color="#FFF" />
                  ) : (
                    <Text style={styles.gradientBtnText}>Use This Route →</Text>
                  )}
                </LinearGradient>
              </Pressable>
            </Animated.View>

            {matchError ? (
              <Text style={styles.errorText}>{matchError}</Text>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </View>
    );
  }

  // ── Choose your seat (shuttles) ──
  if (step === 'seats' && seatTrip) {
    const free = tripSeats ? tripSeats.seatCapacity - tripSeats.takenSeats.length : 0;
    const enoughSeats = free >= seatCount;
    const picked = [...selectedSeats].sort((a, b) => a - b);
    const complete = picked.length === seatCount;
    const together = picked.every((seat, i) => i === 0 || seat === picked[i - 1] + 1);
    const departure = new Date(seatTrip.departureTime);
    const remaining = seatCount - picked.length;

    const summaryTitle =
      picked.length === 0
        ? `Pick ${seatCount} seat${seatCount > 1 ? 's' : ''}`
        : picked.length === 1
          ? `Seat ${seatLabel(picked[0])} · ${isWindowSeat(picked[0]) ? 'Window' : 'Aisle'}`
          : `Seats ${seatsLabel(picked)}`;
    const summaryDetail = !complete
      ? `Tap ${remaining} more seat${remaining > 1 ? 's' : ''} on the map`
      : seatCount > 1
        ? together
          ? 'Your group is seated together'
          : 'Tap a seat to swap it'
        : 'Tap another seat to change';

    return (
      <View style={styles.screen}>
        <StatusBar style="light" />
        <View pointerEvents="none" style={styles.headerBg}>
          <View style={styles.limeCircle} />
        </View>

        <SafeAreaView style={styles.safeArea} edges={['top']}>
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
              <Pressable onPress={goBack} hitSlop={12} style={styles.backBtn}>
                <Ionicons name="chevron-back" size={24} color={colors.primaryDark} />
              </Pressable>
              <View style={styles.flexShrink}>
                <Text style={styles.heading}>Choose your seat</Text>
                <Text style={styles.subheading} numberOfLines={1}>
                  Shuttle · {seatTrip.routeLabel ?? `${origin?.name} → ${destination?.name}`}
                </Text>
              </View>
            </Animated.View>

            <Animated.View entering={FadeInUp.duration(350).delay(40)} style={styles.tripCard}>
              <View style={styles.tripIcon}>
                <Ionicons name="bus-outline" size={24} color={colors.primaryMid} />
              </View>
              <View style={styles.flexShrink}>
                <Text style={styles.tripTitle}>
                  {formatDay(departure)} · {formatTime(departure)} departure
                </Text>
                <Text style={styles.tripSub} numberOfLines={1}>
                  {seatTrip.vehicleModel || 'Shuttle'} · {seatTrip.vehiclePlate}
                </Text>
              </View>
              {tripSeats ? (
                <View style={styles.leftPill}>
                  <Text style={styles.leftPillText}>{free} left</Text>
                </View>
              ) : null}
            </Animated.View>

            {seatsLoading && !tripSeats ? (
              <ActivityIndicator style={{ marginTop: 40 }} color={colors.primaryMid} />
            ) : seatsError ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.errorText}>{seatsError}</Text>
                <Pressable onPress={() => loadSeats(seatTrip.tripId)} style={styles.emptyBtn}>
                  <Text style={styles.emptyBtnText}>Try again</Text>
                </Pressable>
              </View>
            ) : tripSeats ? (
              <>
                <Animated.View entering={FadeInUp.duration(380).delay(80)}>
                  <SeatMap
                    capacity={tripSeats.seatCapacity}
                    taken={tripSeats.takenSeats}
                    selected={selectedSeats}
                    onToggle={toggleSeat}
                  />
                </Animated.View>

                {enoughSeats ? (
                  <>
                    <Animated.View entering={FadeInUp.duration(380).delay(120)} style={styles.summaryCard}>
                      <View style={styles.summaryTile}>
                        <Text style={styles.summaryTileText}>
                          {picked.length === 1 ? seatLabel(picked[0]) : `${picked.length}/${seatCount}`}
                        </Text>
                      </View>
                      <View style={styles.flexShrink}>
                        <Text style={styles.summaryTitle}>{summaryTitle}</Text>
                        <Text style={styles.summarySub}>{summaryDetail}</Text>
                      </View>
                    </Animated.View>

                    <Pressable
                      disabled={!complete || bookingLoading}
                      onPress={() => handleBookTrip(seatTrip.tripId, picked, seatTrip.boardAtStart)}
                      style={({ pressed }) => [pressed && { opacity: 0.9 }, !complete && styles.disabled]}
                    >
                      <LinearGradient
                        colors={['#00443E', '#006052', '#8CF000']}
                        locations={[0, 0.65, 1]}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 0 }}
                        style={styles.gradientBtn}
                      >
                        {bookingLoading ? (
                          <ActivityIndicator color="#FFF" />
                        ) : (
                          <Text style={styles.gradientBtnText}>
                            {!complete
                              ? `Pick ${remaining} more seat${remaining > 1 ? 's' : ''}`
                              : seatCount > 1
                                ? `Confirm ${seatCount} Seats →`
                                : 'Confirm Seat →'}
                          </Text>
                        )}
                      </LinearGradient>
                    </Pressable>
                  </>
                ) : (
                  <View style={styles.waitCard}>
                    <Text style={styles.summaryTitle}>
                      {free === 0 ? 'This shuttle is full' : `Only ${free} seat${free === 1 ? '' : 's'} left`}
                    </Text>
                    <Text style={styles.summarySub}>
                      You need {seatCount}. Join the waitlist and your group gets seats together as soon as they free up.
                    </Text>
                    <Pressable
                      disabled={bookingLoading}
                      onPress={() => handleBookTrip(seatTrip.tripId, undefined, seatTrip.boardAtStart)}
                      style={styles.waitBtn}
                    >
                      <Text style={styles.waitBtnText}>{bookingLoading ? '...' : 'Join the waitlist →'}</Text>
                    </Pressable>
                  </View>
                )}
              </>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </View>
    );
  }

  // ── Booking Confirmation (Screen 4) ──
  if (step === 'booking' && booking) {
    const isConfirmed = booking.status === 'confirmed';

    return (
      <View style={styles.screen}>
        <StatusBar style="light" />
        <View pointerEvents="none" style={styles.headerBg}>
          <View style={styles.limeCircle} />
        </View>

        <SafeAreaView style={styles.safeArea} edges={['top']}>
          <View style={styles.bookingCenter}>
            <Animated.View entering={FadeInUp.duration(400)} style={styles.bookingIconWrap}>
              <Ionicons
                name={isConfirmed ? 'checkmark-circle' : 'time-outline'}
                size={64}
                color={isConfirmed ? colors.primaryMid : '#E8A317'}
              />
            </Animated.View>

            <Animated.Text entering={FadeInUp.duration(400).delay(80)} style={styles.bookingTitle}>
              {isConfirmed ? 'Booking confirmed!' : 'You\'re on the waitlist'}
            </Animated.Text>

            <Animated.Text entering={FadeInUp.duration(400).delay(120)} style={styles.bookingSub}>
              {isConfirmed
                ? `${booking.seatCount > 1 ? 'Seats' : 'Seat'} ${booking.seatsText || booking.seatNumber} reserved. Check Activity for details.`
                : `Position ${booking.waitlistPosition}${
                    booking.seatCount > 1 ? ` for ${booking.seatCount} seats` : ''
                  }. We'll notify you when ${booking.seatCount > 1 ? 'seats open' : 'a seat opens'}.`}
            </Animated.Text>

            <Animated.View entering={FadeInUp.duration(400).delay(200)} style={styles.bookingRoute}>
              <Text style={styles.bookingRouteText}>{booking.routeText}</Text>
            </Animated.View>

            <Animated.View entering={FadeInUp.duration(400).delay(280)}>
              <Pressable onPress={() => router.push('/(tabs)/activity')} style={styles.bookingCta}>
                <Text style={styles.bookingCtaText}>View my bookings</Text>
              </Pressable>

              <Pressable onPress={goBack} style={styles.bookingSecondary}>
                <Text style={styles.bookingSecondaryText}>Search again</Text>
              </Pressable>
            </Animated.View>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  // ── Match Results (Screen 3) ──
  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <View pointerEvents="none" style={styles.headerBg}>
        <View style={styles.limeCircle} />
      </View>

      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable onPress={goBack} hitSlop={12} style={styles.backBtn}>
              <Ionicons name="chevron-back" size={24} color={colors.primaryDark} />
            </Pressable>
            <View>
              <Text style={styles.heading}>
                {matches.length} {rideType}{matches.length === 1 ? '' : 's'} found
              </Text>
              <Text style={styles.subheading}>
                {origin?.name} → {destination?.name} · {formatTime(departureTime)}
              </Text>
            </View>
          </Animated.View>

          {matches.length === 0 && otherShuttles.length > 0 ? (
            <View style={styles.noteCard}>
              <Ionicons name="information-circle-outline" size={20} color={colors.primaryMid} />
              <Text style={styles.noteText}>
                No shuttle passes your pickup at this time. Shuttles run fixed routes — pick one below and
                board at its first stop.
              </Text>
            </View>
          ) : matches.length === 0 ? (
            <Animated.View entering={FadeInUp.duration(400)} style={styles.emptyWrap}>
              <Ionicons name="search-outline" size={48} color={colors.border} />
              <Text style={styles.emptyTitle}>
                No {rideType === 'shuttle' ? 'shuttles' : 'carpools'} right now
              </Text>
              <Text style={styles.emptySub}>
                Try a different time or expand your search area.
              </Text>
              <Pressable onPress={() => setStep('search')} style={styles.emptyBtn}>
                <Text style={styles.emptyBtnText}>Search again</Text>
              </Pressable>
            </Animated.View>
          ) : (
            matches.map((match, idx) => (
              <Animated.View
                key={match.tripId}
                entering={FadeInUp.duration(350).delay(idx * 70)}
              >
                <View style={styles.matchCard}>
                  {/* Driver row */}
                  <View style={styles.matchHeader}>
                    <View style={styles.matchAvatarRow}>
                      <View style={styles.matchAvatar}>
                        <Text style={styles.matchAvatarText}>
                          {driverInitial(match.vehicleModel)}
                        </Text>
                      </View>
                      <View>
                        <Text style={styles.matchName}>
                          {match.vehicleModel || (match.rideType === 'shuttle' ? 'Shuttle' : 'Car')}
                        </Text>
                        <Text style={styles.matchVehicle}>{match.vehiclePlate}</Text>
                      </View>
                    </View>
                    <View style={styles.ratingWrap}>
                      <Ionicons name="star" size={14} color="#E8A317" />
                      <Text style={styles.ratingText}>
                        {matchRatings[idx]}
                      </Text>
                    </View>
                  </View>

                  {/* Info pills */}
                  <View style={styles.matchPills}>
                    <View style={styles.pill}>
                      <Text style={styles.pillText}>
                        {new Date(match.departureTime).toLocaleTimeString(undefined, {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </Text>
                    </View>
                    <View style={styles.pill}>
                      <Text style={styles.pillText}>
                        {match.seatsAvailable} seat{match.seatsAvailable === 1 ? '' : 's'}
                      </Text>
                    </View>
                    <View style={styles.pill}>
                      <Text style={styles.pillText}>
                        +{formatDistance(match.extraDistanceMeters)}
                      </Text>
                    </View>

                    <Pressable
                      style={styles.requestBtn}
                      disabled={bookingLoading}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        if (match.rideType === 'shuttle') openSeatPicker(match);
                        else handleBookTrip(match.tripId);
                      }}
                    >
                      <Text style={styles.requestBtnText}>
                        {bookingLoading ? '...' : match.rideType === 'shuttle' ? 'Choose seat →' : 'Book →'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </Animated.View>
            ))
          )}

          {otherShuttles.length > 0 ? (
            <>
              <Text style={styles.sectionHeading}>All upcoming shuttles</Text>
              {otherShuttles.map((shuttle) => (
                <ShuttleCard key={shuttle.tripId} shuttle={shuttle} onChoose={openSeatPicker} />
              ))}
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

// One upcoming shuttle: its route, when it leaves, seats left, and the
// way into the seat map.
function ShuttleCard({ shuttle, onChoose }: { shuttle: MatchResult; onChoose: (shuttle: MatchResult) => void }) {
  const leaves = new Date(shuttle.departureTime);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${shuttle.routeLabel}, ${formatDay(leaves)} ${formatTime(leaves)}. Choose seat.`}
      onPress={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        onChoose(shuttle);
      }}
      style={({ pressed }) => [styles.matchCard, pressed && { opacity: 0.85 }]}
    >
      <View style={styles.matchAvatarRow}>
        <View style={styles.matchAvatar}>
          <Ionicons name="bus" size={20} color={colors.lime} />
        </View>
        <View style={styles.flexShrink}>
          <Text style={styles.matchName} numberOfLines={1}>{shuttle.routeLabel}</Text>
          <Text style={styles.matchVehicle}>
            {shuttle.vehicleModel || 'Shuttle'} · {shuttle.vehiclePlate}
          </Text>
        </View>
      </View>
      <View style={[styles.matchPills, { marginTop: 12 }]}>
        <View style={styles.pill}>
          <Text style={styles.pillText}>
            {formatDay(leaves)} · {formatTime(leaves)}
          </Text>
        </View>
        <View style={styles.pill}>
          <Text style={styles.pillText}>{shuttle.seatsAvailable} left</Text>
        </View>
        <View style={styles.requestBtn}>
          <Text style={styles.requestBtnText}>Choose seat →</Text>
        </View>
      </View>
    </Pressable>
  );
}

// ── Styles ──

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  safeArea: { flex: 1 },
  headerBg: {
    position: 'absolute',
    top: 0, left: 0, right: 0,
    height: 160,
    backgroundColor: colors.headerBackground,
    overflow: 'hidden',
  },
  limeCircle: {
    position: 'absolute',
    top: -60, right: -70,
    width: 200, height: 200,
    borderRadius: 100,
    backgroundColor: colors.lime,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingBottom: 130,
  },

  /* Header */
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
    marginBottom: 18,
  },
  backBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.9)',
    alignItems: 'center', justifyContent: 'center',
  },
  heading: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '700',
  },
  subheading: {
    color: 'rgba(255,255,255,0.65)',
    fontSize: 13,
    fontWeight: '500',
  },

  /* Toggle */
  toggleRow: {
    marginBottom: 18,
  },

  /* Fields */
  fieldLabel: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
    marginTop: 6,
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  fieldBarFlex: {
    flex: 1,
  },
  mapBtn: {
    width: 52,
    height: 52,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  gpsLoadingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.card,
    borderRadius: radii.pill,
    paddingHorizontal: 16,
    height: 52,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gpsLoadingText: {
    fontSize: 14,
    color: colors.subtitle,
    fontWeight: '500',
  },

  /* Date / Time */
  dateTimeRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 10,
  },
  dateTimeHalf: { flex: 1 },
  infoChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  infoChipText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  infoChipPressed: {
    opacity: 0.7,
    borderColor: colors.primaryMid,
  },

  /* Date / time picker sheet (iOS) */
  pickerBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 40, 34, 0.25)',
  },
  pickerSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 34,
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingBottom: 8,
  },
  pickerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  pickerCancel: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.subtitle,
  },
  pickerDone: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.primaryMid,
  },
  pickerControl: {
    alignSelf: 'center',
  },

  /* Seats */
  seatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderRadius: radii.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginTop: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  seatLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  seatText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  seatButtons: {
    flexDirection: 'row',
    gap: 16,
  },
  seatBtn: {
    width: 32, height: 32,
    borderRadius: 16,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seatBtnText: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.primaryDark,
  },

  /* Switch */
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderRadius: radii.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  switchTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  switchSub: {
    fontSize: 12,
    color: colors.subtitle,
    marginTop: 2,
  },

  /* Gradient button */
  gradientBtn: {
    marginTop: 22,
    minHeight: 52,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradientBtnText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },

  errorText: {
    color: colors.error,
    fontSize: 13,
    marginTop: 14,
  },

  /* ── Route options (Screen 2) ── */
  mapArea: {
    backgroundColor: colors.lightGreen,
    borderRadius: radii.xl,
    padding: 20,
    marginBottom: 16,
    minHeight: 160,
    justifyContent: 'space-between',
  },
  mapLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.card,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  mapLabelDot: {
    width: 8, height: 8,
    borderRadius: 4,
    backgroundColor: colors.lime,
  },
  mapLabelText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.text,
  },
  mapRouteViz: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 0,
    marginTop: 20,
  },
  mapDotStart: {
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: colors.primaryMid,
    borderWidth: 3, borderColor: colors.card,
  },
  mapRouteLine: {
    flex: 1, height: 3,
    backgroundColor: colors.primaryMid,
  },
  mapDotMid: {
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: colors.primaryDark,
    borderWidth: 2, borderColor: colors.card,
  },
  mapDotEnd: {
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: colors.lime,
    borderWidth: 3, borderColor: colors.card,
  },
  routeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 16,
    marginBottom: 10,
    borderWidth: 1.5,
    borderColor: colors.border,
    gap: 14,
  },
  routeCardSelected: {
    borderColor: colors.primaryMid,
    backgroundColor: '#F0FAF6',
  },
  routeIcon: {
    width: 42, height: 42,
    borderRadius: 21,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  routeIconSelected: {
    backgroundColor: colors.lightGreen,
  },
  routeTextWrap: { flex: 1 },
  routeLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  routeMeta: {
    fontSize: 13,
    color: colors.subtitle,
    marginTop: 2,
  },
  radioOuter: {
    width: 24, height: 24, borderRadius: 12,
    borderWidth: 2, borderColor: colors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  radioOuterSelected: {
    borderColor: colors.primaryMid,
  },
  radioInner: {
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: colors.primaryMid,
  },

  /* ── Match Results (Screen 3) ── */
  emptyWrap: {
    alignItems: 'center',
    marginTop: 60,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },
  emptySub: {
    fontSize: 13,
    color: colors.subtitle,
    textAlign: 'center',
  },
  emptyBtn: {
    marginTop: 10,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: radii.pill,
    backgroundColor: colors.primaryDark,
  },
  emptyBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  matchCard: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    padding: 18,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  matchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  matchAvatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  matchAvatar: {
    width: 44, height: 44,
    borderRadius: 22,
    backgroundColor: colors.primaryDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  matchAvatarText: {
    color: colors.lime,
    fontSize: 18,
    fontWeight: '700',
  },
  matchName: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  matchVehicle: {
    fontSize: 12,
    color: colors.subtitle,
    marginTop: 1,
  },
  ratingWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  ratingText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  matchPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  pill: {
    backgroundColor: colors.lightGreen,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryMid,
  },
  requestBtn: {
    marginLeft: 'auto',
    borderWidth: 1.5,
    borderColor: colors.primaryMid,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  requestBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.primaryMid,
  },

  /* ── Choose your seat (shuttles) ── */
  flexShrink: { flex: 1 },
  sectionHeading: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.text,
    marginTop: 18,
    marginBottom: 10,
  },
  noteCard: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 14,
  },
  noteText: { flex: 1, fontSize: 13, lineHeight: 19, color: colors.subtitle },
  sectionSub: { fontSize: 13, lineHeight: 18, color: colors.subtitle, marginTop: -4, marginBottom: 12 },
  tripCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.card,
    borderRadius: 26,
    padding: 16,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 14,
    elevation: 3,
  },
  tripIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tripTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  tripSub: { fontSize: 13, color: colors.subtitle, marginTop: 2 },
  leftPill: {
    backgroundColor: colors.lightGreen,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  leftPillText: { fontSize: 13, fontWeight: '700', color: colors.primaryMid },
  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.primaryDark,
    borderRadius: 26,
    padding: 16,
    marginTop: 18,
  },
  summaryTile: {
    minWidth: 58,
    height: 58,
    borderRadius: 16,
    paddingHorizontal: 8,
    backgroundColor: '#9AF000',
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryTileText: { fontSize: 20, fontWeight: '800', color: colors.primaryDark },
  summaryTitle: { fontSize: 17, fontWeight: '800', color: '#FFFFFF' },
  summarySub: { fontSize: 13, lineHeight: 18, color: '#B9DCD0', marginTop: 3 },
  disabled: { opacity: 0.55 },
  waitCard: {
    backgroundColor: colors.primaryDark,
    borderRadius: 26,
    padding: 18,
    marginTop: 18,
    gap: 4,
  },
  waitBtn: {
    alignSelf: 'flex-start',
    marginTop: 12,
    backgroundColor: '#9AF000',
    borderRadius: radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  waitBtnText: { fontSize: 14, fontWeight: '800', color: colors.primaryDark },

  /* ── Booking Confirmation (Screen 4) ── */
  bookingCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
  },
  bookingIconWrap: {
    marginBottom: 20,
  },
  bookingTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
  },
  bookingSub: {
    fontSize: 15,
    color: colors.subtitle,
    textAlign: 'center',
    marginTop: 10,
    lineHeight: 22,
  },
  bookingRoute: {
    backgroundColor: colors.lightGreen,
    borderRadius: radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 10,
    marginTop: 24,
  },
  bookingRouteText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.primaryMid,
  },
  bookingCta: {
    backgroundColor: colors.primaryDark,
    borderRadius: radii.md,
    paddingHorizontal: 28,
    paddingVertical: 14,
    marginTop: 30,
    alignItems: 'center',
  },
  bookingCtaText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  bookingSecondary: {
    padding: 14,
    marginTop: 8,
    alignItems: 'center',
  },
  bookingSecondaryText: {
    color: colors.primaryMid,
    fontSize: 15,
    fontWeight: '600',
  },
});
