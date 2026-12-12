// Module 4: SOS screen with a 3-second confirmation (proposal: "SOS screen
// with 3-second confirmation").
//
//  idle       big SOS button. Tap it once.
//  countdown  "Sending in 3… 2… 1", with a large Cancel. Stops accidental
//             presses without slowing a real emergency.
//  sent       who was told, live status (polled: open / acknowledged by an
//             admin / resolved), Call 119, and "I'm safe" which closes the
//             SOS and tells the same people.
//
// Opened from the live-trip screen (with ?tripId=, so the alert is tied
// to the trip and its room) or from Account / Safety settings (no trip).
// Works for everyone, verified or not.
import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest, GeoPoint } from '../lib/api';
import type { SafetyAlert } from '../lib/realtime';
import { radii } from '../lib/theme';

const COUNTDOWN_SECONDS = 3;
const POLL_MS = 10_000;
const RED = '#C62828';
const DARK_RED = '#8E1414';

type Stage = 'idle' | 'countdown' | 'sending' | 'sent';

// Best-effort location, never blocking the SOS: last known first, then a
// fresh fix raced against a short timeout.
async function currentLocation(): Promise<GeoPoint | null> {
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    if (permission.status !== 'granted') return null;
    const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000 });
    if (last) return { lat: last.coords.latitude, lng: last.coords.longitude };
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    return fresh ? { lat: fresh.coords.latitude, lng: fresh.coords.longitude } : null;
  } catch {
    return null;
  }
}

export default function SosScreen() {
  const params = useLocalSearchParams<{ tripId?: string }>();
  const tripId = typeof params.tripId === 'string' && params.tripId ? params.tripId : null;

  const [token, setToken] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>('idle');
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const [alert, setAlert] = useState<SafetyAlert | null>(null);
  const [contactCount, setContactCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  // Ask for location once when the screen opens (not at send time), and
  // pick up an SOS that's already open (e.g. the app was closed).
  useEffect(() => {
    (async () => {
      const stored = await getToken();
      if (!stored) {
        router.replace('/');
        return;
      }
      setToken(stored);
      Location.getForegroundPermissionsAsync()
        .then((p) => (p.status === 'undetermined' ? Location.requestForegroundPermissionsAsync() : p))
        .catch(() => undefined);
      const [mine, contacts] = await Promise.all([
        apiRequest<{ alerts: SafetyAlert[] }>('/api/me/sos', { token: stored }),
        apiRequest<{ contacts: unknown[] }>('/api/me/emergency-contacts', { token: stored }),
      ]);
      if (mine.ok && mine.data.alerts.length > 0) {
        setAlert(mine.data.alerts[0]);
        setStage('sent');
      }
      if (contacts.ok) setContactCount(contacts.data.contacts.length);
    })();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, []);

  const send = useCallback(async () => {
    if (!token) return;
    setStage('sending');
    const location = await currentLocation();
    const result = await apiRequest<{ alert: SafetyAlert }>('/api/sos', {
      method: 'POST',
      token,
      body: { tripId, location, message: tripId ? 'SOS pressed during a trip' : 'SOS pressed' },
    });
    if (!result.ok) {
      setStage('idle');
      setError(result.message);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert('SOS could not be sent', `${result.message}\n\nIf you are in danger, call 119 now.`, [
        { text: 'Call 119', onPress: () => Linking.openURL('tel:119') },
        { text: 'Close', style: 'cancel' },
      ]);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setAlert(result.data.alert);
    setStage('sent');
  }, [token, tripId]);

  function startCountdown() {
    setError('');
    setCount(COUNTDOWN_SECONDS);
    setStage('countdown');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    let left = COUNTDOWN_SECONDS;
    timer.current = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
        send();
      } else {
        setCount(left);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      }
    }, 1000);
  }

  function cancel() {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setStage('idle');
    Haptics.selectionAsync();
  }

  // While an SOS is open, refresh its status so "an admin is on it" shows up.
  useEffect(() => {
    if (stage !== 'sent' || !token || !alert || alert.status === 'resolved') return;
    const poll = setInterval(async () => {
      const mine = await apiRequest<{ alerts: SafetyAlert[] }>('/api/me/sos', { token });
      if (!mine.ok) return;
      const current = mine.data.alerts.find((a) => a.id === alert.id);
      setAlert(current ?? { ...alert, status: 'resolved' });
    }, POLL_MS);
    return () => clearInterval(poll);
  }, [stage, token, alert]);

  function confirmSafe() {
    Alert.alert("Mark yourself safe?", 'This closes the SOS. Admins and your emergency contacts are told you are safe.', [
      { text: 'Not yet', style: 'cancel' },
      { text: "I'm safe", onPress: markSafe },
    ]);
  }

  async function markSafe() {
    if (!token || !alert) return;
    setBusy(true);
    const result = await apiRequest<{ alert: SafetyAlert }>(`/api/sos/${alert.id}/safe`, { method: 'POST', token });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setAlert(result.data.alert);
  }

  const red = stage === 'countdown' || stage === 'sending' || (stage === 'sent' && alert?.status !== 'resolved');

  return (
    <View style={[styles.screen, red && styles.screenRed]}>
      <StatusBar style={red ? 'light' : 'dark'} />
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <View style={styles.header}>
          {stage !== 'countdown' && stage !== 'sending' ? (
            <Pressable hitSlop={12} onPress={() => router.back()} style={[styles.close, red && styles.closeOnRed]}>
              <Ionicons name="close" size={22} color={red ? '#FFFFFF' : '#5B1A1A'} />
            </Pressable>
          ) : (
            <View style={styles.close} />
          )}
          <Text style={[styles.headerTitle, red && styles.onRed]}>Emergency SOS</Text>
          <View style={styles.close} />
        </View>

        {stage === 'idle' ? (
          <Animated.View entering={FadeIn.duration(250)} style={styles.body}>
            <Text style={styles.lead}>
              Sends your location to company admins{contactCount ? ` and your ${contactCount} emergency contact${contactCount === 1 ? '' : 's'}` : ''}
              {tripId ? ', and alerts everyone on this trip.' : '.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send SOS. You will have 3 seconds to cancel."
              onPress={startCountdown}
              style={({ pressed }) => [styles.bigButton, pressed && styles.bigPressed]}
            >
              <Ionicons name="alert-circle" size={46} color="#FFFFFF" />
              <Text style={styles.bigText}>SOS</Text>
            </Pressable>
            <Text style={styles.hint}>Tap once. You get {COUNTDOWN_SECONDS} seconds to cancel.</Text>
            {contactCount === 0 ? (
              <Pressable onPress={() => router.push('/emergency-contacts')} style={styles.warnBox}>
                <Ionicons name="person-add-outline" size={18} color="#8A5A00" />
                <Text style={styles.warnText}>No emergency contacts yet. Add someone to be notified too.</Text>
              </Pressable>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable onPress={() => Linking.openURL('tel:119')} style={styles.callButton}>
              <Ionicons name="call" size={18} color={RED} />
              <Text style={styles.callText}>Call 119 (Police emergency)</Text>
            </Pressable>
          </Animated.View>
        ) : null}

        {stage === 'countdown' || stage === 'sending' ? (
          <View style={styles.body}>
            <Text style={[styles.lead, styles.onRed]}>{stage === 'sending' ? 'Sending SOS…' : 'Sending SOS in'}</Text>
            {stage === 'countdown' ? (
              <Animated.Text key={count} entering={ZoomIn.duration(250)} style={styles.count}>
                {count}
              </Animated.Text>
            ) : (
              <ActivityIndicator size="large" color="#FFFFFF" style={styles.sending} />
            )}
            {stage === 'countdown' ? (
              <Pressable onPress={cancel} style={({ pressed }) => [styles.cancel, pressed && styles.bigPressed]}>
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {stage === 'sent' && alert ? (
          <Animated.View entering={FadeIn.duration(300)} style={styles.body}>
            <Ionicons
              name={alert.status === 'resolved' ? 'shield-checkmark' : 'radio-outline'}
              size={64}
              color={alert.status === 'resolved' ? '#1D7A35' : '#FFFFFF'}
            />
            <Text style={[styles.sentTitle, alert.status !== 'resolved' && styles.onRed]}>
              {alert.status === 'resolved' ? 'SOS closed' : 'SOS sent'}
            </Text>
            <Text style={[styles.lead, alert.status !== 'resolved' && styles.onRed]}>
              {alert.status === 'open'
                ? 'Admins and your emergency contacts have been alerted with your location. Stay where it is safe.'
                : alert.status === 'acknowledged'
                  ? 'An admin has seen your SOS and is responding.'
                  : 'You marked yourself safe, or an admin closed this SOS.'}
            </Text>
            <View style={[styles.statusPill, alert.status === 'resolved' && styles.statusPillDone]}>
              <Text style={[styles.statusText, alert.status === 'resolved' && styles.statusTextDone]}>
                {alert.status === 'open' ? 'Waiting for an admin' : alert.status === 'acknowledged' ? 'Admin responding' : 'Resolved'}
                {' · sent '}
                {new Date(alert.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </Text>
            </View>
            {alert.status !== 'resolved' ? (
              <>
                <Pressable onPress={() => Linking.openURL('tel:119')} style={styles.callOnRed}>
                  <Ionicons name="call" size={18} color={RED} />
                  <Text style={styles.callText}>Call 119</Text>
                </Pressable>
                <Pressable disabled={busy} onPress={confirmSafe} style={({ pressed }) => [styles.safeButton, pressed && styles.bigPressed]}>
                  <Text style={styles.safeText}>{busy ? 'Saving…' : "I'm safe"}</Text>
                </Pressable>
              </>
            ) : (
              <Pressable onPress={() => router.back()} style={styles.callButton}>
                <Text style={[styles.callText, styles.doneText]}>Done</Text>
              </Pressable>
            )}
            {error ? <Text style={[styles.error, styles.onRed]}>{error}</Text> : null}
          </Animated.View>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FFF6F5' },
  screenRed: { backgroundColor: RED },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingTop: 8 },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  closeOnRed: { backgroundColor: 'rgba(255,255,255,0.15)' },
  headerTitle: { fontSize: 17, fontWeight: '800', color: '#5B1A1A' },
  onRed: { color: '#FFFFFF' },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, gap: 22 },
  lead: { fontSize: 16, lineHeight: 23, textAlign: 'center', color: '#5B1A1A' },
  bigButton: {
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: RED,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 10,
    borderColor: '#F7C9C4',
    shadowColor: RED,
    shadowOpacity: 0.45,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  bigPressed: { transform: [{ scale: 0.96 }], opacity: 0.9 },
  bigText: { color: '#FFFFFF', fontSize: 40, fontWeight: '900', letterSpacing: 3 },
  hint: { color: '#7A3A3A', fontSize: 14, fontWeight: '600' },
  count: { color: '#FFFFFF', fontSize: 140, fontWeight: '900', lineHeight: 150 },
  sending: { marginVertical: 40 },
  cancel: { backgroundColor: '#FFFFFF', borderRadius: radii.pill, paddingVertical: 18, paddingHorizontal: 70 },
  cancelText: { color: DARK_RED, fontSize: 20, fontWeight: '900' },
  sentTitle: { fontSize: 30, fontWeight: '900', color: '#1D7A35' },
  statusPill: { backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: radii.pill, paddingHorizontal: 14, paddingVertical: 7 },
  statusPillDone: { backgroundColor: '#E3F6E7' },
  statusText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  statusTextDone: { color: '#1D7A35' },
  callButton: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10 },
  callOnRed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderRadius: radii.pill,
    paddingVertical: 14,
    paddingHorizontal: 34,
  },
  callText: { color: RED, fontWeight: '800', fontSize: 15 },
  doneText: { color: '#1D7A35' },
  safeButton: { borderWidth: 2, borderColor: '#FFFFFF', borderRadius: radii.pill, paddingVertical: 14, paddingHorizontal: 50 },
  safeText: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFF4D6',
    borderRadius: radii.md,
    padding: 12,
  },
  warnText: { flex: 1, color: '#8A5A00', fontSize: 13, fontWeight: '600' },
  error: { color: RED, fontSize: 14, fontWeight: '600', textAlign: 'center' },
});
