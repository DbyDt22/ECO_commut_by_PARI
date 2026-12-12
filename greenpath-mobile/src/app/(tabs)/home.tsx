// Home — Passenger / Driver modes (design/home-modes/*.png).
//
// No role is chosen at sign-up any more: every employee can book seats AND
// offer seats. The first time Home opens, the "How are you travelling?"
// sheet asks which view to show by default; the Passenger | Driver switch
// flips between them anytime (and remembers the last one on the backend).
//
// Everything shown is real data:
//  - Passenger: your next/live booking, its real route + live vehicle
//  - Driver: your next/live trip, real seat counts and route progress, and
//    this week's seat-fill summary from GET /api/driver/summary
// Wallet (Module 3) opens /wallet. Impact (Module 3 carbon) opens /impact;
// the passenger summary card shows this month's real CO2e avoided from
// GET /api/carbon/summary.
import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { getToken, clearToken } from '../../lib/auth-token';
import { apiRequest, AuthUser, GeoPoint } from '../../lib/api';
import { CarbonSummary, formatCo2 } from '../../lib/carbon';
import { RideType, saveRideType, saveTravelMode, TravelMode } from '../../lib/travel-mode';
import { useRealtime, ServerMessage } from '../../lib/realtime';
import { describePoint, progressAlongRoute } from '../../lib/route-progress';
import { colors } from '../../lib/theme';
import ModeToggle from '../../components/home/mode-toggle';
import ModeSheet from '../../components/home/mode-sheet';
import RideTypeSheet from '../../components/home/ride-type-sheet';
import RoutePreview from '../../components/home/route-preview';
import ProgressRing from '../../components/home/progress-ring';

type HomeUser = AuthUser & { preferredMode?: TravelMode | null; preferredRideType?: RideType | null };

type Booking = {
  id: string;
  status: string;
  seatNumber: number | null;
  trip: {
    id: string;
    origin: GeoPoint;
    destination: GeoPoint;
    departureTime: string;
    status?: string;
    vehiclePlate: string;
    vehicleModel: string;
  };
};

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

type LiveTrip = {
  id: string;
  status: string;
  routePath: GeoPoint[];
  seatCapacity: number;
  seatsBooked: number;
  driverName: string;
  lastLocation: { lat: number; lng: number; recordedAt: string } | null;
};

type DriverSummary = {
  trips: number;
  seatsBooked: number;
  seatCapacity: number;
  fillPercent: number | null;
  waitingRequests: number;
};

const GRADIENT = ['#00443E', '#006052', '#8CF000'] as const;

function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

function partOfDay(date: Date): string {
  const h = date.getHours();
  if (h < 12) return 'Morning';
  if (h < 17) return 'Afternoon';
  return 'Evening';
}

// "Today 5:30 PM" / "Tomorrow 7:30 AM" / "Wed 3 Dec 8:00 AM"
function whenLabel(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(date) - startOf(new Date())) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return `${date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

function secondsAgo(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

export default function HomeScreen() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<HomeUser | null>(null);
  const [mode, setMode] = useState<TravelMode>('passenger');
  const [showSheet, setShowSheet] = useState(false);
  const [rideType, setRideType] = useState<RideType | null>(null);
  const [showRideSheet, setShowRideSheet] = useState(false);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [driverTrips, setDriverTrips] = useState<DriverTrip[]>([]);
  const [summary, setSummary] = useState<DriverSummary | null>(null);
  const [carbon, setCarbon] = useState<CarbonSummary | null>(null);
  const [live, setLive] = useState<LiveTrip | null>(null);
  const [vehiclePos, setVehiclePos] = useState<{ point: GeoPoint; recordedAt: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const [mapWidth, setMapWidth] = useState(0);
  const modeInitialised = useRef(false);

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);

    const me = await apiRequest<{ user: HomeUser }>('/api/auth/me', { token: stored });
    if (!me.ok) {
      if (me.unauthorized) {
        await clearToken();
        router.replace('/');
        return;
      }
      setError(me.message);
      setLoading(false);
      return;
    }

    setUser(me.data.user);
    // Only adopt the server's mode on the first load, so a quick toggle
    // isn't overwritten by a later refresh.
    if (!modeInitialised.current) {
      modeInitialised.current = true;
      const savedMode = me.data.user.preferredMode ?? null;
      const savedRide = me.data.user.preferredRideType ?? null;
      setMode(savedMode ?? 'passenger');
      setRideType(savedRide);
      // A passenger who never picked Carpool / Shuttle starts again at the
      // Passenger / Driver sheet; choosing Passenger then opens the ride sheet.
      setShowSheet(!savedMode || (savedMode === 'passenger' && !savedRide));
    }

    const [b, t, s, c] = await Promise.all([
      apiRequest<{ bookings: Booking[] }>('/api/bookings/mine', { token: stored }),
      apiRequest<{ trips: DriverTrip[] }>('/api/trips/mine', { token: stored }),
      apiRequest<{ summary: DriverSummary }>('/api/driver/summary', { token: stored }),
      apiRequest<CarbonSummary>('/api/carbon/summary', { token: stored }),
    ]);
    if (b.ok) setBookings(b.data.bookings);
    if (t.ok) setDriverTrips(t.data.trips);
    if (s.ok) setSummary(s.data.summary);
    if (c.ok) setCarbon(c.data);
    setError('');
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // --- which trip the big card shows ---
  const nextBooking =
    bookings.find((b) => b.status === 'confirmed' && b.trip.status === 'in_progress') ??
    bookings
      .filter(
        (b) =>
          (b.status === 'confirmed' || b.status === 'waitlisted') &&
          b.trip.status !== 'completed' &&
          b.trip.status !== 'cancelled' &&
          new Date(b.trip.departureTime).getTime() > Date.now(),
      )
      .sort((a, c) => new Date(a.trip.departureTime).getTime() - new Date(c.trip.departureTime).getTime())[0];

  const nextDriverTrip =
    driverTrips.find((t) => t.status === 'in_progress') ?? driverTrips.find((t) => t.status === 'scheduled');

  const cardTripId =
    mode === 'driver' ? nextDriverTrip?.id : nextBooking?.status === 'confirmed' ? nextBooking.trip.id : undefined;

  // Live snapshot (route polyline, seats, last position) for the card trip.
  useEffect(() => {
    setLive(null);
    setVehiclePos(null);
    if (!token || !cardTripId) return;
    let cancelled = false;
    apiRequest<{ trip: LiveTrip }>(`/api/trips/${cardTripId}/live`, { token }).then((result) => {
      if (cancelled || !result.ok) return;
      setLive(result.data.trip);
      const last = result.data.trip.lastLocation;
      if (last) setVehiclePos({ point: { lat: last.lat, lng: last.lng }, recordedAt: last.recordedAt });
    });
    return () => {
      cancelled = true;
    };
  }, [token, cardTripId]);

  // Live vehicle updates while the card trip is running.
  const isLive = live?.status === 'in_progress';
  const handleMessage = useCallback(
    (message: ServerMessage) => {
      if (message.type === 'location' && message.tripId === cardTripId) {
        setVehiclePos({ point: { lat: message.lat, lng: message.lng }, recordedAt: message.recordedAt });
      } else if (message.type === 'trip_status' && message.tripId === cardTripId) {
        load();
      }
    },
    [cardTripId, load],
  );
  useRealtime({ token: isLive ? token : null, tripId: isLive ? cardTripId : null, onMessage: handleMessage });

  // Tick the "Live · 3s ago" label.
  useEffect(() => {
    if (!isLive) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isLive]);

  function changeMode(next: TravelMode) {
    setMode(next);
    setShowSheet(false);
    if (token) saveTravelMode(token, next); // fire-and-forget: the view already switched
    // Passenger -> also ask Carpool or Shuttle, if they haven't chosen yet.
    // The short delay lets the first sheet finish closing: iOS can't
    // present a second modal while one is still animating away.
    if (next === 'passenger' && !rideType) {
      setTimeout(() => setShowRideSheet(true), 450);
    }
  }

  function chooseRideType(next: RideType) {
    setRideType(next);
    setShowRideSheet(false);
    if (token) saveRideType(token, next);
  }

  function onMapLayout(event: LayoutChangeEvent) {
    setMapWidth(Math.round(event.nativeEvent.layout.width));
  }

  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color={colors.primaryMid} />
      </View>
    );
  }

  const firstName = user?.fullName?.split(' ')[0] ?? '';
  const initial = (user?.fullName ?? '?').charAt(0).toUpperCase();

  // Route for the preview: the planned polyline once started, else a
  // straight line between the trip's endpoints.
  const cardEndpoints =
    mode === 'driver'
      ? nextDriverTrip && [nextDriverTrip.origin, nextDriverTrip.destination]
      : nextBooking && [nextBooking.trip.origin, nextBooking.trip.destination];
  const previewPath = live && live.routePath.length >= 2 ? live.routePath : cardEndpoints ?? [];
  const tripProgress =
    vehiclePos && previewPath.length >= 2 ? progressAlongRoute(vehiclePos.point, previewPath).fraction : 0;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      {/* Decorative corner shapes */}
      <View pointerEvents="none" style={styles.limeArc} />
      <View pointerEvents="none" style={styles.darkArc} />

      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {/* Header */}
          <Animated.View entering={FadeInDown.duration(380)} style={styles.header}>
            <Pressable onPress={() => router.push('/account')} style={styles.avatar} accessibilityLabel="Account">
              <Text style={styles.avatarText}>{initial}</Text>
            </Pressable>
            <View style={styles.flex}>
              <Text style={styles.greeting}>{greeting()}</Text>
              <Text style={styles.name} numberOfLines={1}>
                {firstName}
              </Text>
            </View>
            <Pressable onPress={() => router.push('/activity')} style={styles.bell} accessibilityLabel="Activity">
              <Ionicons name="notifications-outline" size={24} color={colors.primaryDark} />
            </Pressable>
          </Animated.View>

          <Animated.View entering={FadeInDown.duration(380).delay(40)}>
            <ModeToggle mode={mode} onChange={changeMode} />
          </Animated.View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {/* Main trip card */}
          <Animated.View key={mode} entering={FadeInUp.duration(380)} style={styles.card}>
            {mode === 'passenger' ? (
              nextBooking ? (
                <>
                  <View style={styles.cardTop}>
                    <View style={styles.flex}>
                      <Text style={styles.cardLabel}>Next ride · {whenLabel(nextBooking.trip.departureTime)}</Text>
                      <Text style={styles.cardTitle} numberOfLines={1}>
                        {partOfDay(new Date(nextBooking.trip.departureTime))}{' '}
                        {live ? (live.seatCapacity >= 8 ? 'shuttle' : 'carpool') : 'ride'}
                      </Text>
                    </View>
                    <View style={styles.chip}>
                      <Text style={styles.chipText}>
                        {isLive ? 'LIVE' : nextBooking.status === 'waitlisted' ? 'WAITLISTED' : 'CONFIRMED'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.cardSub} numberOfLines={1}>
                    {[
                      nextBooking.trip.vehiclePlate,
                      live?.driverName,
                      live ? `${Math.max(0, live.seatsBooked - 1)} co-passenger${live.seatsBooked - 1 === 1 ? '' : 's'}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <MapBox
                    onLayout={onMapLayout}
                    width={mapWidth}
                    path={previewPath}
                    vehicle={vehiclePos?.point ?? null}
                    liveLabel={isLive && vehiclePos ? `Live · ${secondsAgo(vehiclePos.recordedAt, now)}` : null}
                  />
                  <GradientButton
                    label={isLive ? 'View Live Trip' : nextBooking.status === 'waitlisted' ? 'View Booking' : 'View Trip'}
                    onPress={() =>
                      nextBooking.status === 'confirmed'
                        ? router.push(`/trip/${nextBooking.trip.id}`)
                        : router.push('/activity')
                    }
                  />
                </>
              ) : (
                rideType === 'shuttle' ? (
                  <EmptyCard
                    label="No rides booked"
                    title="Need a shuttle?"
                    detail="Book a seat on a company van or bus going your way."
                    cta="Book a ride"
                    onPress={() => router.push('/services?type=shuttle')}
                  />
                ) : (
                  <EmptyCard
                    label="No rides booked"
                    title="Going somewhere?"
                    detail="Find colleagues driving your way and book a seat."
                    cta="Find a ride"
                    onPress={() => router.push('/services?type=carpool')}
                  />
                )
              )
            ) : nextDriverTrip ? (
              <>
                <View style={styles.cardTop}>
                  <View style={styles.flex}>
                    <Text style={styles.cardLabel}>Your trip · {whenLabel(nextDriverTrip.departureTime)}</Text>
                    <Text style={styles.cardTitle} numberOfLines={1}>
                      {nextDriverTrip.vehiclePlate} · to {describePoint(nextDriverTrip.destination)}
                    </Text>
                  </View>
                  <View style={styles.chip}>
                    <Text style={styles.chipText}>
                      {live?.seatsBooked ?? nextDriverTrip.seatsBooked} / {live?.seatCapacity ?? nextDriverTrip.seatCapacity} seats
                    </Text>
                  </View>
                </View>
                <Text style={styles.cardSub} numberOfLines={1}>
                  {describePoint(nextDriverTrip.origin)} → {describePoint(nextDriverTrip.destination)}
                  {nextDriverTrip.vehicleModel ? ` · ${nextDriverTrip.vehicleModel}` : ''}
                </Text>
                <MapBox
                  onLayout={onMapLayout}
                  width={mapWidth}
                  path={previewPath}
                  vehicle={vehiclePos?.point ?? null}
                  liveLabel={isLive && vehiclePos ? `Live · ${secondsAgo(vehiclePos.recordedAt, now)}` : null}
                />
                {isLive ? (
                  <View style={styles.progressTrack}>
                    <LinearGradient
                      colors={GRADIENT}
                      start={{ x: 0, y: 0.5 }}
                      end={{ x: 1, y: 0.5 }}
                      style={[styles.progressFill, { width: `${Math.round(tripProgress * 100)}%` }]}
                    />
                  </View>
                ) : null}
                <GradientButton
                  label={nextDriverTrip.status === 'scheduled' ? 'Start Trip' : 'Manage Trip'}
                  onPress={() => router.push(`/trip/${nextDriverTrip.id}`)}
                />
              </>
            ) : (
              <EmptyCard
                label="No trips published"
                title="Driving to work?"
                detail="Publish your route and fill the empty seats in your car."
                cta="Publish a trip"
                onPress={() => router.push('/offer-ride')}
              />
            )}
          </Animated.View>

          {/* Quick actions */}
          <Animated.View entering={FadeInUp.duration(380).delay(60)} style={styles.tiles}>
            {mode === 'passenger' ? (
              <>
                <Tile icon="search" label="Find ride" onPress={() => router.push('/services?type=carpool')} />
                <Tile icon="bus-outline" label="Book shuttle" onPress={() => router.push('/services?type=shuttle')} />
                <Tile icon="wallet-outline" label="Wallet" onPress={() => router.push('/wallet')} />
                <Tile icon="leaf-outline" label="Impact" onPress={() => router.push('/impact')} />
              </>
            ) : (
              <>
                <Tile icon="add" label="Publish trip" onPress={() => router.push('/offer-ride')} />
                <Tile icon="list-outline" label="My trips" onPress={() => router.push('/driver-trips')} />
                <Tile
                  icon="people-outline"
                  label="Requests"
                  badge={summary?.waitingRequests || undefined}
                  onPress={() => router.push('/trip-requests')}
                />
                <Tile icon="leaf-outline" label="Impact" onPress={() => router.push('/impact')} />
              </>
            )}
          </Animated.View>

          {/* Dark summary card */}
          <Animated.View entering={FadeInUp.duration(380).delay(120)}>
            {mode === 'passenger' ? (
              <Pressable style={styles.summary} onPress={() => router.push('/impact')}>
                <ProgressRing percent={carbon?.totals.reductionPercent ?? 0} />
                <View style={styles.flex}>
                  <Text style={styles.summaryTitle}>
                    {carbon && carbon.thisMonth.trips > 0
                      ? `${formatCo2(carbon.thisMonth.avoidedKg)} CO₂ avoided`
                      : 'CO₂ impact'}
                  </Text>
                  <Text style={styles.summarySub}>
                    {carbon && carbon.thisMonth.trips > 0
                      ? `This month · ${carbon.thisMonth.trips} shared trip${carbon.thisMonth.trips === 1 ? '' : 's'}${
                          carbon.totals.reductionPercent != null
                            ? ` · ${carbon.totals.reductionPercent}% less than driving alone`
                            : ''
                        }`
                      : carbon && carbon.totals.trips > 0
                        ? `${formatCo2(carbon.totals.avoidedKg)} avoided so far · no shared trips yet this month`
                        : 'Share a ride to see the CO₂ you save'}
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={24} color={colors.lime} />
              </Pressable>
            ) : (
              <Pressable style={styles.summary} onPress={() => router.push('/trip-requests')}>
                <ProgressRing percent={summary?.fillPercent ?? 0} />
                <View style={styles.flex}>
                  <Text style={styles.summaryTitle}>
                    {summary?.fillPercent != null ? `${summary.fillPercent}% seats filled` : 'No trips this week'}
                  </Text>
                  <Text style={styles.summarySub}>
                    This week · {summary?.trips ?? 0} trip{summary?.trips === 1 ? '' : 's'} ·{' '}
                    {summary?.waitingRequests ?? 0} request{summary?.waitingRequests === 1 ? '' : 's'} waiting
                  </Text>
                </View>
                <Ionicons name="arrow-forward" size={24} color={colors.lime} />
              </Pressable>
            )}
          </Animated.View>
        </ScrollView>
      </SafeAreaView>

      <ModeSheet visible={showSheet} onChoose={changeMode} />
      <RideTypeSheet visible={showRideSheet && !showSheet} onChoose={chooseRideType} />
    </View>
  );
}

function MapBox({
  onLayout,
  width,
  path,
  vehicle,
  liveLabel,
}: {
  onLayout: (event: LayoutChangeEvent) => void;
  width: number;
  path: GeoPoint[];
  vehicle: GeoPoint | null;
  liveLabel: string | null;
}) {
  return (
    <View onLayout={onLayout} style={styles.mapBox}>
      {width > 0 ? <RoutePreview path={path} vehicle={vehicle} width={width} height={170} /> : null}
      {liveLabel ? (
        <View style={styles.liveChip}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>{liveLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}

function GradientButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.buttonShadow, pressed && styles.pressed]}>
      <LinearGradient colors={GRADIENT} locations={[0, 0.55, 1]} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.button}>
        <Text style={styles.buttonText}>{label} →</Text>
      </LinearGradient>
    </Pressable>
  );
}

function EmptyCard({
  label,
  title,
  detail,
  cta,
  onPress,
}: {
  label: string;
  title: string;
  detail: string;
  cta: string;
  onPress: () => void;
}) {
  return (
    <>
      <Text style={styles.cardLabel}>{label}</Text>
      <Text style={styles.cardTitle}>{title}</Text>
      <Text style={styles.cardSub}>{detail}</Text>
      <GradientButton label={cta} onPress={onPress} />
    </>
  );
}

function Tile({
  icon,
  label,
  onPress,
  soon,
  badge,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  soon?: boolean;
  badge?: number;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.tile, pressed && styles.pressed]}>
      <View style={styles.tileIcon}>
        <Ionicons name={icon} size={24} color={colors.primaryDark} />
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{badge}</Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.tileLabel} numberOfLines={1}>
        {label}
      </Text>
      {soon ? <Text style={styles.soon}>Soon</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#EFF6F3' },
  center: { alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  content: { paddingHorizontal: 18, paddingBottom: 130, gap: 16 },

  limeArc: {
    position: 'absolute',
    top: -190,
    right: -230,
    width: 480,
    height: 480,
    borderRadius: 240,
    backgroundColor: colors.lime,
  },
  darkArc: {
    position: 'absolute',
    top: -230,
    right: -215,
    width: 470,
    height: 470,
    borderRadius: 235,
    backgroundColor: '#00524A',
  },

  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primaryDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.lime, fontSize: 24, fontWeight: '800' },
  greeting: { color: '#5E726B', fontSize: 15 },
  name: { color: '#1B302B', fontSize: 26, fontWeight: '800' },
  bell: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  error: { color: colors.error, fontSize: 13 },

  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 30,
    padding: 20,
    gap: 12,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.08,
    shadowRadius: 20,
    elevation: 5,
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardLabel: { color: '#5E726B', fontSize: 14, fontWeight: '600' },
  cardTitle: { color: colors.primaryDark, fontSize: 25, fontWeight: '800', marginTop: 2 },
  cardSub: { color: '#5E726B', fontSize: 14 },
  chip: { backgroundColor: colors.lightGreen, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
  chipText: { color: colors.primaryDark, fontSize: 13, fontWeight: '800' },

  mapBox: { height: 170, borderRadius: 18, overflow: 'hidden', backgroundColor: '#EAF3EF' },
  liveChip: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 6,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  liveDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#7ED321' },
  liveText: { color: colors.primaryDark, fontSize: 13, fontWeight: '700' },

  progressTrack: { height: 8, borderRadius: 4, backgroundColor: colors.lightGreen, overflow: 'hidden' },
  progressFill: { height: 8, borderRadius: 4 },

  buttonShadow: {
    borderRadius: 20,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 12,
    elevation: 6,
  },
  button: { height: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.985 }] },

  tiles: { flexDirection: 'row', gap: 10 },
  tile: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 8,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 10,
    elevation: 2,
  },
  tileIcon: {
    width: 50,
    height: 50,
    borderRadius: 15,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLabel: { color: '#1B302B', fontSize: 13, fontWeight: '700' },
  soon: { color: '#8A9C95', fontSize: 10, fontWeight: '700', marginTop: -6 },
  badge: {
    position: 'absolute',
    top: -5,
    right: -5,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: colors.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: colors.primaryDark, fontSize: 11, fontWeight: '800' },

  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    backgroundColor: colors.primaryDark,
    borderRadius: 26,
    padding: 18,
  },
  summaryTitle: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  summarySub: { color: '#BFD9CF', fontSize: 13, marginTop: 3 },
});
