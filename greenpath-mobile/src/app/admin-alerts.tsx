// Module 4: admin safety inbox. Loads alerts over REST, then subscribes to
// the WebSocket admin feed so new admin_alert / SOS events appear live.
import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp, Layout } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest } from '../lib/api';
import { useRealtime, SafetyAlert, ServerMessage } from '../lib/realtime';
import { colors, radii, softShadow } from '../lib/theme';
import SegmentedPill from '../components/ui/segmented-pill';
import AlertCard from '../components/safety/alert-card';

type Filter = 'open' | 'acknowledged' | 'resolved';

export default function AdminAlertsScreen() {
  const [token, setToken] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<SafetyAlert[]>([]);
  const [filter, setFilter] = useState<Filter>('open');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);
    const result = await apiRequest<{ alerts: SafetyAlert[] }>('/api/admin/alerts', { token: stored });
    if (result.ok) {
      setAlerts(result.data.alerts);
      setError('');
    } else {
      setError(result.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleMessage = useCallback((message: ServerMessage) => {
    if (message.type === 'safety_alert' || message.type === 'alert_updated') {
      setAlerts((current) => [message.alert, ...current.filter((a) => a.id !== message.alert.id)]);
      if (message.type === 'safety_alert') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
    }
  }, []);

  const { status } = useRealtime({ token, adminFeed: true, onMessage: handleMessage });

  async function act(alert: SafetyAlert, action: 'acknowledge' | 'resolve') {
    if (!token) return;
    setBusyId(alert.id);
    const result = await apiRequest<{ alert: SafetyAlert }>(`/api/admin/alerts/${alert.id}/${action}`, {
      method: 'POST',
      token,
    });
    setBusyId(null);
    if (result.ok) {
      setAlerts((current) => current.map((a) => (a.id === alert.id ? result.data.alert : a)));
    } else {
      setError(result.message);
    }
  }

  const visible = alerts.filter((a) => a.status === filter);
  const openCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>Safety alerts</Text>
            <Text style={styles.live}>{status === 'open' ? '● Live' : status === 'connecting' ? '○ Connecting' : '○ Offline'}</Text>
          </Animated.View>

          <View style={styles.filters}>
            <SegmentedPill label={`Open (${openCount})`} selected={filter === 'open'} onPress={() => setFilter('open')} />
            <SegmentedPill label="Acknowledged" selected={filter === 'acknowledged'} onPress={() => setFilter('acknowledged')} />
            <SegmentedPill label="Resolved" selected={filter === 'resolved'} onPress={() => setFilter('resolved')} />
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {loading ? (
            <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
          ) : visible.length === 0 ? (
            <Text style={styles.empty}>No {filter} alerts.</Text>
          ) : (
            visible.map((alert) => (
              <Animated.View key={alert.id} layout={Layout} entering={FadeInUp.duration(300)}>
                <AlertCard alert={alert}>
                  {alert.tripId ? (
                    <SmallButton label="View trip" onPress={() => router.push(`/trip/${alert.tripId}`)} />
                  ) : null}
                  {alert.location ? (
                    <SmallButton
                      label="Map"
                      onPress={() =>
                        Linking.openURL(`https://www.google.com/maps?q=${alert.location!.lat},${alert.location!.lng}`)
                      }
                    />
                  ) : null}
                  {alert.status === 'open' ? (
                    <SmallButton
                      label={busyId === alert.id ? '…' : 'Acknowledge'}
                      onPress={() => act(alert, 'acknowledge')}
                    />
                  ) : null}
                  {alert.status !== 'resolved' ? (
                    <SmallButton
                      label={busyId === alert.id ? '…' : 'Resolve'}
                      strong
                      onPress={() => act(alert, 'resolve')}
                    />
                  ) : null}
                </AlertCard>
              </Animated.View>
            ))
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function SmallButton({ label, onPress, strong }: { label: string; onPress: () => void; strong?: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.smallButton, strong && styles.smallButtonStrong]} hitSlop={6}>
      <Text style={[styles.smallButtonText, strong && styles.smallButtonTextStrong]}>{label}</Text>
    </Pressable>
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
  heading: { flex: 1, color: colors.primaryDark, fontSize: 22, fontWeight: '700' },
  live: { color: colors.subtitle, fontSize: 12, fontWeight: '700' },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  error: { color: colors.error, fontSize: 13 },
  loading: { marginTop: 40 },
  empty: { color: colors.subtitle, fontSize: 14, textAlign: 'center', marginTop: 40 },
  smallButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  smallButtonStrong: { backgroundColor: colors.primaryMid, borderColor: colors.primaryMid },
  smallButtonText: { color: colors.primaryDark, fontSize: 12, fontWeight: '700' },
  smallButtonTextStrong: { color: '#FFFFFF' },
});
