// Module 4: live trip screen. One screen for everyone on a trip; what you
// can do depends on your access (returned by GET /api/trips/:id/live):
//  - rider:  watch the vehicle's live position + safety status, press SOS
//  - driver: start/complete the trip, share GPS (real phone GPS, or a
//            "Simulate drive" mode that walks the planned route — with an
//            optional detour — so the anomaly detector can be demoed
//            without actually driving)
//  - admin:  watch, same as a rider
// Module 4 completion: a live map (Leaflet in a WebView), arrival
// detection (the driver is prompted to complete; the server completes it
// after a grace period otherwise), stall / signal-lost notices, and the
// SOS button opens the SOS screen with its 3-second confirmation.
import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../../lib/auth-token';
import { apiRequest, GeoPoint } from '../../lib/api';
import { formatLkr } from '../../lib/wallet';
import { useRealtime, SafetyAlert, ServerMessage } from '../../lib/realtime';
import {
  describePoint,
  offsetFromRoute,
  pointAlongRoute,
  progressAlongRoute,
  routeLengthMeters,
} from '../../lib/route-progress';
import { formatDateTime, formatDistance } from '../../lib/format';
import { colors, radii, softShadow } from '../../lib/theme';
import PrimaryButton from '../../components/ui/primary-button';
import RouteStrip, { SafetyStage, STAGE_COLORS, STAGE_LABELS } from '../../components/safety/route-strip';
import SosButton from '../../components/safety/sos-button';
import AlertCard from '../../components/safety/alert-card';
import LiveMap from '../../components/safety/live-map';

type LiveTrip = {
  id: string;
  status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | string;
  departureTime: string;
  startedAt: string | null;
  arrivedAt?: string | null;
  origin: GeoPoint;
  destination: GeoPoint;
  routePath: GeoPoint[];
  vehiclePlate: string;
  vehicleModel: string;
  driverName: string;
  lastLocation: {
    lat: number;
    lng: number;
    speedMps: number | null;
    deviationMeters: number | null;
    recordedAt: string;
  } | null;
};

type Position = {
  point: GeoPoint;
  speedMps: number | null;
  deviationMeters: number | null;
  recordedAt: string;
};

type Sharing = 'off' | 'gps' | 'sim';

const SIM_TICK_MS = 2000;
const SIM_STEP_METERS = 60; // ~108 km/h — quick enough to demo a whole route
const SIM_DETOUR_METERS = 500;
const TRAIL_MAX_POINTS = 300;

const STATUS_LABELS: Record<string, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export default function LiveTripScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tripId = typeof id === 'string' ? id : null;

  const [token, setToken] = useState<string | null>(null);
  const [access, setAccess] = useState<'driver' | 'rider' | 'admin' | null>(null);
  const [trip, setTrip] = useState<LiveTrip | null>(null);
  const [alerts, setAlerts] = useState<SafetyAlert[]>([]);
  const [position, setPosition] = useState<Position | null>(null);
  const [stage, setStage] = useState<SafetyStage>('normal');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<Sharing>('off');
  const [detour, setDetour] = useState(false);
  // Path driven since this screen opened (for the map), and arrival state.
  const [trail, setTrail] = useState<GeoPoint[]>([]);
  const [arrived, setArrived] = useState(false);

  const detourRef = useRef(false);
  detourRef.current = detour;

  const upsertAlert = useCallback((alert: SafetyAlert) => {
    setAlerts((current) => [alert, ...current.filter((a) => a.id !== alert.id)]);
  }, []);

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);
    if (!tripId) return;

    const result = await apiRequest<{ access: 'driver' | 'rider' | 'admin'; trip: LiveTrip; alerts: SafetyAlert[] }>(
      `/api/trips/${tripId}/live`,
      { token: stored },
    );

    if (!result.ok) {
      setError(result.message);
      setLoading(false);
      return;
    }

    setError('');
    setAccess(result.data.access);
    setTrip(result.data.trip);
    setAlerts(result.data.alerts);
    setArrived(Boolean(result.data.trip.arrivedAt));
    const last = result.data.trip.lastLocation;
    if (last) {
      setPosition({
        point: { lat: last.lat, lng: last.lng },
        speedMps: last.speedMps,
        deviationMeters: last.deviationMeters,
        recordedAt: last.recordedAt,
      });
    }
    // Reflect the highest still-open alert in the banner.
    const open = result.data.alerts.filter((a) => a.status !== 'resolved' && a.source === 'detector');
    const rank = { warning: 1, admin_alert: 2, sos: 3 } as const;
    const highest = open.sort((a, b) => rank[b.level] - rank[a.level])[0];
    setStage(highest ? highest.level : 'normal');
    setLoading(false);
  }, [tripId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleMessage = useCallback(
    (message: ServerMessage) => {
      switch (message.type) {
        case 'location':
          if (message.tripId !== tripId) return;
          setPosition({
            point: { lat: message.lat, lng: message.lng },
            speedMps: message.speedMps,
            deviationMeters: message.deviationMeters,
            recordedAt: message.recordedAt,
          });
          setTrail((current) => [...current.slice(-(TRAIL_MAX_POINTS - 1)), { lat: message.lat, lng: message.lng }]);
          setStage(message.stage);
          return;
        case 'trip_arrived':
          if (message.tripId !== tripId) return;
          setArrived(true);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setNotice('The vehicle has reached the destination.');
          return;
        case 'stall_cleared':
          if (message.tripId === tripId) setNotice('The vehicle is moving again.');
          return;
        case 'signal_lost':
          if (message.tripId === tripId) setNotice("The driver's phone has stopped sending its location. Admins have been alerted.");
          return;
        case 'signal_restored':
          if (message.tripId === tripId) setNotice('Live location is back.');
          return;
        case 'safety_alert':
          if (message.alert.tripId !== tripId) return;
          upsertAlert(message.alert);
          Haptics.notificationAsync(
            message.alert.level === 'warning'
              ? Haptics.NotificationFeedbackType.Warning
              : Haptics.NotificationFeedbackType.Error,
          );
          return;
        case 'alert_updated':
          if (message.alert.tripId === tripId) upsertAlert(message.alert);
          return;
        case 'back_on_route':
          if (message.tripId !== tripId) return;
          setStage('normal');
          setNotice('Vehicle is back on its planned route.');
          return;
        case 'trip_status':
          if (message.tripId !== tripId) return;
          setTrip((current) => (current ? { ...current, status: message.status } : current));
          if (message.status === 'in_progress') load(); // pick up the new route polyline
          if (message.status === 'completed') {
            setSharing('off');
            if (message.autoCompleted) {
              setNotice(
                message.fareTotalCents
                  ? `Trip completed automatically after arriving. Fuel cost ${formatLkr(message.fareTotalCents)} shared.`
                  : 'Trip completed automatically after arriving at the destination.',
              );
            }
          }
          return;
        case 'error':
          if (!message.tripId || message.tripId === tripId) setNotice(message.message);
          return;
        default:
          return;
      }
    },
    [tripId, upsertAlert, load],
  );

  const { status: connection, send } = useRealtime({ token, tripId, onMessage: handleMessage });

  // After a reconnect, refresh the snapshot so nothing missed while offline is lost.
  // (The first connect is skipped — the initial load() above covers it.)
  const connectedBefore = useRef(false);
  useEffect(() => {
    if (connection !== 'open') return;
    if (connectedBefore.current) load();
    connectedBefore.current = true;
  }, [connection, load]);

  // --- Driver: real GPS sharing ---
  useEffect(() => {
    if (sharing !== 'gps' || !tripId) return;
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;

    (async () => {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setNotice('Location permission is needed to share your position.');
        setSharing('off');
        return;
      }
      subscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 },
        (location) => {
          send({
            type: 'location',
            tripId,
            lat: location.coords.latitude,
            lng: location.coords.longitude,
            speedMps: location.coords.speed ?? undefined,
            headingDeg: location.coords.heading ?? undefined,
          });
        },
      );
      if (cancelled) subscription.remove();
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [sharing, tripId, send]);

  // --- Driver: simulated drive along the planned route (demo mode) ---
  const routePath = trip?.routePath ?? [];
  useEffect(() => {
    if (sharing !== 'sim' || !tripId || routePath.length < 2) return;
    const total = routeLengthMeters(routePath);
    let along = position ? progressAlongRoute(position.point, routePath).travelledMeters : 0;

    const tick = () => {
      const point = detourRef.current
        ? offsetFromRoute(routePath, along, SIM_DETOUR_METERS)
        : pointAlongRoute(routePath, along);
      send({ type: 'location', tripId, lat: point.lat, lng: point.lng, speedMps: SIM_STEP_METERS / (SIM_TICK_MS / 1000) });
      if (!detourRef.current) along = Math.min(total, along + SIM_STEP_METERS);
    };

    tick();
    const timer = setInterval(tick, SIM_TICK_MS);
    return () => clearInterval(timer);
    // position is read once when the simulation starts, on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharing, tripId, routePath, send]);

  async function startTrip() {
    if (!token || !tripId) return;
    setBusy(true);
    const result = await apiRequest<{ routePath: GeoPoint[]; startedAt: string }>(`/api/trips/${tripId}/start`, {
      method: 'POST',
      token,
    });
    setBusy(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setTrip((current) =>
      current
        ? { ...current, status: 'in_progress', routePath: result.data.routePath, startedAt: result.data.startedAt }
        : current,
    );
    setNotice('Trip started. Turn on location sharing below.');
  }

  function confirmComplete() {
    Alert.alert('Complete trip?', 'Location sharing will stop for everyone on this trip.', [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Complete', style: 'destructive', onPress: completeTrip },
    ]);
  }

  async function completeTrip() {
    if (!token || !tripId) return;
    setBusy(true);
    setSharing('off');
    const result = await apiRequest<{ fareTotalCents?: number | null }>(`/api/trips/${tripId}/complete`, {
      method: 'POST',
      token,
    });
    setBusy(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    // Module 3: passengers' fuel shares are charged now and paid to the driver.
    if (result.data.fareTotalCents) {
      setNotice(`Trip complete. Fuel cost ${formatLkr(result.data.fareTotalCents)} shared; see Wallet for details.`);
    }
    setTrip((current) => (current ? { ...current, status: 'completed' } : current));
  }

  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color={colors.primaryMid} />
      </View>
    );
  }

  if (!trip) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.errorText}>{error || 'Trip not found.'}</Text>
        <Pressable onPress={() => router.back()} style={styles.backLink}>
          <Text style={styles.backLinkText}>← Go back</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  const progress = position && routePath.length >= 2 ? progressAlongRoute(position.point, routePath) : null;
  const totalMeters = routeLengthMeters(routePath);
  const isDriver = access === 'driver';
  const live = trip.status === 'in_progress';
  const stageColor = STAGE_COLORS[stage];

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>Live trip</Text>
            <View style={styles.connection}>
              <View
                style={[
                  styles.connectionDot,
                  { backgroundColor: connection === 'open' ? '#2E9E5B' : connection === 'connecting' ? '#D99A00' : '#9AA5A1' },
                ]}
              />
              <Text style={styles.connectionText}>
                {connection === 'open' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Offline'}
              </Text>
            </View>
          </Animated.View>

          <Animated.View entering={FadeInUp.duration(380)} style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.vehicle}>
                {trip.vehicleModel || 'Shuttle'} · {trip.vehiclePlate}
              </Text>
              <View style={[styles.statusPill, live && styles.statusPillLive]}>
                <Text style={[styles.statusPillText, live && styles.statusPillTextLive]}>
                  {STATUS_LABELS[trip.status] ?? trip.status}
                </Text>
              </View>
            </View>
            <Text style={styles.meta}>
              Driver {trip.driverName} · departs {formatDateTime(trip.departureTime)}
            </Text>
          </Animated.View>

          {live || position ? (
            <Animated.View
              entering={FadeInUp.duration(380).delay(40)}
              style={[styles.banner, { backgroundColor: `${stageColor}18`, borderColor: stageColor }]}
            >
              <Ionicons
                name={stage === 'normal' ? 'shield-checkmark' : 'warning'}
                size={20}
                color={stageColor}
              />
              <View style={styles.flex}>
                <Text style={[styles.bannerTitle, { color: stageColor }]}>{STAGE_LABELS[stage]}</Text>
                <Text style={styles.bannerText}>
                  {position?.deviationMeters != null
                    ? `${formatDistance(position.deviationMeters)} from the planned route`
                    : 'Route monitoring starts with the first location'}
                </Text>
              </View>
            </Animated.View>
          ) : null}

          <Animated.View entering={FadeInUp.duration(380).delay(60)} style={styles.mapCard}>
            <LiveMap
              route={routePath}
              origin={trip.origin}
              destination={trip.destination}
              vehicle={position?.point ?? null}
              trail={trail}
              stageColor={stageColor}
            />
          </Animated.View>

          {isDriver && live && arrived ? (
            <Animated.View entering={FadeInUp.duration(380)} style={[styles.card, styles.arrivedCard]}>
              <View style={styles.rowBetween}>
                <Ionicons name="flag" size={22} color={colors.primaryDark} />
                <View style={styles.flex}>
                  <Text style={styles.sectionTitle}>You've reached the destination</Text>
                  <Text style={styles.meta}>Complete the trip to stop sharing and settle fares. It completes on its own if you forget.</Text>
                </View>
              </View>
              <PrimaryButton label={busy ? 'Completing…' : 'Complete trip'} onPress={confirmComplete} disabled={busy} />
            </Animated.View>
          ) : null}

          <Animated.View entering={FadeInUp.duration(380).delay(80)} style={styles.card}>
            <RouteStrip
              fraction={progress ? progress.fraction : null}
              travelledMeters={progress?.travelledMeters ?? 0}
              totalMeters={totalMeters}
              stage={stage}
              fromLabel={describePoint(trip.origin)}
              toLabel={describePoint(trip.destination)}
            />
            {position ? (
              <Text style={styles.lastUpdate}>
                Last update {new Date(position.recordedAt).toLocaleTimeString()}
                {position.speedMps != null ? ` · ${Math.round(position.speedMps * 3.6)} km/h` : ''}
              </Text>
            ) : null}
            {routePath.length < 2 ? (
              <Text style={styles.lastUpdate}>The planned route appears once the driver starts the trip.</Text>
            ) : null}
          </Animated.View>

          {notice ? (
            <Pressable onPress={() => setNotice('')}>
              <Text style={styles.notice}>{notice}</Text>
            </Pressable>
          ) : null}

          {isDriver && trip.status !== 'completed' && trip.status !== 'cancelled' ? (
            <Animated.View entering={FadeInUp.duration(380).delay(120)} style={styles.card}>
              <Text style={styles.sectionTitle}>Driver controls</Text>

              {trip.status === 'scheduled' ? (
                <PrimaryButton label={busy ? 'Starting…' : 'Start trip  →'} onPress={startTrip} disabled={busy} />
              ) : (
                <>
                  <ToggleRow
                    title="Share my GPS location"
                    subtitle="Uses this phone’s location. Keep this screen open while driving."
                    value={sharing === 'gps'}
                    onChange={(on) => setSharing(on ? 'gps' : 'off')}
                  />
                  <ToggleRow
                    title="Simulate drive (demo)"
                    subtitle="Moves along the planned route without driving."
                    value={sharing === 'sim'}
                    onChange={(on) => {
                      setDetour(false);
                      setSharing(on ? 'sim' : 'off');
                    }}
                  />
                  {sharing === 'sim' ? (
                    <ToggleRow
                      title="Simulate detour"
                      subtitle="Pushes the vehicle ~500 m off route to trigger the safety detector."
                      value={detour}
                      onChange={setDetour}
                    />
                  ) : null}
                  <PrimaryButton
                    label={busy ? 'Completing…' : 'Complete trip'}
                    variant="outline"
                    onPress={confirmComplete}
                    disabled={busy}
                  />
                </>
              )}
            </Animated.View>
          ) : null}

          {trip.status !== 'completed' && trip.status !== 'cancelled' ? (
            <Animated.View entering={FadeInUp.duration(380).delay(160)} style={[styles.card, styles.sosCard]}>
              <SosButton onPress={() => router.push({ pathname: '/sos', params: { tripId: trip.id } })} />
              <Pressable onPress={() => Linking.openURL('tel:119')} hitSlop={8}>
                <Text style={styles.callLink}>Or call 119 (Police emergency)</Text>
              </Pressable>
            </Animated.View>
          ) : null}

          <View style={styles.alertsSection}>
            <Text style={styles.sectionTitle}>Safety alerts</Text>
            {alerts.length === 0 ? (
              <Text style={styles.meta}>No alerts on this trip.</Text>
            ) : (
              alerts.map((alert) => <AlertCard key={alert.id} alert={alert} />)
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function ToggleRow({
  title,
  subtitle,
  value,
  onChange,
}: {
  title: string;
  subtitle: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.flex}>
        <Text style={styles.toggleTitle}>{title}</Text>
        <Text style={styles.toggleSubtitle}>{subtitle}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.primaryMid, false: colors.border }}
        thumbColor="#FFFFFF"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  safeArea: { flex: 1 },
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
  heading: { flex: 1, color: colors.primaryDark, fontSize: 22, fontWeight: '700' },
  connection: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  connectionDot: { width: 8, height: 8, borderRadius: 4 },
  connectionText: { color: colors.subtitle, fontSize: 12, fontWeight: '700' },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 18, gap: 12, ...softShadow },
  mapCard: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 6, ...softShadow },
  arrivedCard: { borderWidth: 1.5, borderColor: colors.primaryMid },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  vehicle: { flex: 1, color: colors.primaryDark, fontSize: 16, fontWeight: '700' },
  meta: { color: colors.subtitle, fontSize: 13 },
  statusPill: { backgroundColor: colors.lightGreen, borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 5 },
  statusPillLive: { backgroundColor: colors.primaryMid },
  statusPillText: { color: colors.primaryDark, fontSize: 12, fontWeight: '700' },
  statusPillTextLive: { color: '#FFFFFF' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radii.md, borderWidth: 1.5, padding: 14 },
  bannerTitle: { fontSize: 15, fontWeight: '800' },
  bannerText: { color: colors.text, fontSize: 13, marginTop: 2 },
  lastUpdate: { color: colors.subtitle, fontSize: 12, textAlign: 'center' },
  notice: {
    color: colors.primaryDark,
    backgroundColor: colors.lightGreen,
    borderRadius: radii.md,
    padding: 12,
    fontSize: 13,
    overflow: 'hidden',
  },
  sectionTitle: { color: colors.primaryDark, fontSize: 16, fontWeight: '700' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  toggleTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  toggleSubtitle: { color: colors.subtitle, fontSize: 12, marginTop: 2 },
  sosCard: { alignItems: 'center', paddingVertical: 22 },
  callLink: { color: '#C62828', fontSize: 13, fontWeight: '700' },
  alertsSection: { gap: 10, marginTop: 4 },
  errorText: { color: colors.error, fontSize: 14, textAlign: 'center' },
  backLink: { marginTop: 16 },
  backLinkText: { color: colors.primaryMid, fontSize: 14, fontWeight: '700' },
});
