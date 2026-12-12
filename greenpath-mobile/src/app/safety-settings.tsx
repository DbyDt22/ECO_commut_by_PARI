// Module 4: safety settings (the proposal's "women-only and
// emergency-contact settings" + corporate verification).
//  - Work email: verified or not; verify here with a 6-digit code.
//  - Women-only rides: request access; a company admin approves it. Once
//    approved you can offer women-only trips and book them, and choose to
//    see only women-only rides.
//  - Trip sharing: email your emergency contacts when a ride starts and ends.
//  - Shortcuts to emergency contacts and the SOS screen.
import { useCallback, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest, AuthUser } from '../lib/api';
import { SafetyPreferences } from '../lib/safety';
import { colors, radii, softShadow } from '../lib/theme';
import ListRow from '../components/ui/list-row';
import VerifyEmailSheet from '../components/safety/verify-email-sheet';

export default function SafetySettingsScreen() {
  const params = useLocalSearchParams<{ verify?: string }>();
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [prefs, setPrefs] = useState<SafetyPreferences | null>(null);
  const [contactCount, setContactCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [verifyOpen, setVerifyOpen] = useState(false);

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);
    const [me, safety, contacts] = await Promise.all([
      apiRequest<{ user: AuthUser }>('/api/auth/me', { token: stored }),
      apiRequest<{ preferences: SafetyPreferences }>('/api/me/safety-preferences', { token: stored }),
      apiRequest<{ contacts: unknown[] }>('/api/me/emergency-contacts', { token: stored }),
    ]);
    if (me.ok) {
      setUser(me.data.user);
      if (params.verify === '1' && !me.data.user.emailVerified) setVerifyOpen(true);
    }
    if (safety.ok) setPrefs(safety.data.preferences);
    else setError(safety.message);
    if (contacts.ok) setContactCount(contacts.data.contacts.length);
    setLoading(false);
  }, [params.verify]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function save(changes: Partial<Pick<SafetyPreferences, 'preferWomenOnly' | 'shareTripsWithContacts'>>) {
    if (!token || !prefs) return;
    setPrefs({ ...prefs, ...changes }); // optimistic
    const result = await apiRequest<{ preferences: SafetyPreferences }>('/api/me/safety-preferences', {
      method: 'PATCH',
      token,
      body: changes,
    });
    if (result.ok) {
      setPrefs(result.data.preferences);
      Haptics.selectionAsync();
    } else {
      setError(result.message);
      load();
    }
  }

  async function womenOnly(action: 'request' | 'withdraw') {
    if (!token) return;
    setBusy(true);
    const result = await apiRequest<{ preferences: SafetyPreferences; message: string }>(
      '/api/me/safety-preferences/women-only',
      { method: 'POST', token, body: { action } },
    );
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setPrefs(result.data.preferences);
    setNotice(result.data.message);
  }

  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color={colors.primaryMid} />
      </View>
    );
  }

  const status = prefs?.womenOnlyStatus ?? 'none';

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView contentContainerStyle={styles.content}>
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>Safety settings</Text>
          </Animated.View>

          {error ? (
            <Pressable onPress={() => setError('')}>
              <Text style={styles.error}>{error}</Text>
            </Pressable>
          ) : null}
          {notice ? (
            <Pressable onPress={() => setNotice('')}>
              <Text style={styles.notice}>{notice}</Text>
            </Pressable>
          ) : null}

          {/* Work email */}
          <Animated.View entering={FadeInUp.duration(360)} style={styles.card}>
            <View style={styles.rowTop}>
              <Ionicons
                name={user?.emailVerified ? 'checkmark-circle' : 'mail-unread-outline'}
                size={24}
                color={user?.emailVerified ? '#1D7A35' : '#B26A00'}
              />
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>{user?.emailVerified ? 'Work email verified' : 'Verify your work email'}</Text>
                <Text style={styles.cardBody}>
                  {user?.emailVerified
                    ? `${user.email}. You can offer and book rides.`
                    : 'Needed before you can offer or book rides. SOS always works, verified or not.'}
                </Text>
              </View>
            </View>
            {!user?.emailVerified ? (
              <Pressable onPress={() => setVerifyOpen(true)} style={({ pressed }) => [styles.actionButton, pressed && styles.pressed]}>
                <Text style={styles.actionText}>Verify now</Text>
              </Pressable>
            ) : null}
          </Animated.View>

          {/* Women-only */}
          <Animated.View entering={FadeInUp.duration(360).delay(60)} style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.emoji}>👩</Text>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>Women-only rides</Text>
                <Text style={styles.cardBody}>
                  Trips where the driver and every passenger have women-only access. A company admin confirms each
                  request.
                </Text>
              </View>
            </View>
            <View style={[styles.statusPill, STATUS_STYLE[status].pill]}>
              <Text style={[styles.statusText, STATUS_STYLE[status].text]}>{STATUS_STYLE[status].label}</Text>
            </View>

            {status === 'none' || status === 'rejected' ? (
              <Pressable
                disabled={busy}
                onPress={() => womenOnly('request')}
                style={({ pressed }) => [styles.actionButton, pressed && styles.pressed]}
              >
                <Text style={styles.actionText}>{status === 'rejected' ? 'Ask again' : 'Request access'}</Text>
              </Pressable>
            ) : null}
            {status === 'pending' ? (
              <Pressable disabled={busy} onPress={() => womenOnly('withdraw')} hitSlop={8}>
                <Text style={styles.link}>Withdraw request</Text>
              </Pressable>
            ) : null}
            {status === 'approved' ? (
              <View style={styles.toggleRow}>
                <View style={styles.flex}>
                  <Text style={styles.toggleTitle}>Only show me women-only rides</Text>
                  <Text style={styles.toggleSub}>Applies to Find a ride and ride matching.</Text>
                </View>
                <Switch
                  value={prefs?.preferWomenOnly ?? false}
                  onValueChange={(value) => save({ preferWomenOnly: value })}
                  trackColor={{ true: colors.primaryMid, false: colors.border }}
                  thumbColor="#FFFFFF"
                />
              </View>
            ) : null}
          </Animated.View>

          {/* Trip sharing */}
          <Animated.View entering={FadeInUp.duration(360).delay(120)} style={styles.card}>
            <View style={styles.toggleRow}>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>Share my rides</Text>
                <Text style={styles.cardBody}>
                  Email my emergency contacts when a ride starts (vehicle, driver, route, expected arrival) and when it
                  ends.
                </Text>
              </View>
              <Switch
                value={prefs?.shareTripsWithContacts ?? false}
                onValueChange={(value) => save({ shareTripsWithContacts: value })}
                trackColor={{ true: colors.primaryMid, false: colors.border }}
                thumbColor="#FFFFFF"
              />
            </View>
            {contactCount === 0 ? (
              <Text style={styles.warn}>You have no emergency contacts yet, so nobody would be emailed.</Text>
            ) : (
              <Text style={styles.toggleSub}>
                {contactCount} emergency contact{contactCount === 1 ? '' : 's'} (only those with an email address are
                emailed).
              </Text>
            )}
          </Animated.View>

          <View style={styles.links}>
            <ListRow
              icon="🆘"
              title="Emergency contacts"
              subtitle="Notified if you send an SOS"
              onPress={() => router.push('/emergency-contacts')}
            />
            <ListRow
              icon="🚨"
              title="Emergency SOS"
              subtitle="Alert admins and your contacts with your location"
              onPress={() => router.push('/sos')}
            />
          </View>
        </ScrollView>
      </SafeAreaView>

      <VerifyEmailSheet
        visible={verifyOpen}
        email={user?.email ?? ''}
        onClose={() => setVerifyOpen(false)}
        onVerified={() => {
          setVerifyOpen(false);
          setNotice('Email verified. You can now offer and book rides.');
          load();
        }}
      />
    </View>
  );
}

const STATUS_STYLE = {
  none: { label: 'Not requested', pill: { backgroundColor: '#EEF1F0' }, text: { color: colors.subtitle } },
  pending: { label: 'Waiting for admin approval', pill: { backgroundColor: '#FFF4D6' }, text: { color: '#8A5A00' } },
  approved: { label: 'Approved', pill: { backgroundColor: '#E3F6E7' }, text: { color: '#1D7A35' } },
  rejected: { label: 'Not approved. Contact your admin', pill: { backgroundColor: '#FBE7E3' }, text: { color: colors.error } },
} as const;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 60, gap: 14 },
  pressed: { opacity: 0.75 },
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
  heading: { fontSize: 26, fontWeight: '800', color: colors.primaryDark },
  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 18, gap: 12, ...softShadow },
  rowTop: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  emoji: { fontSize: 22 },
  cardTitle: { fontSize: 16, fontWeight: '800', color: colors.primaryDark },
  cardBody: { fontSize: 13.5, color: colors.subtitle, lineHeight: 19, marginTop: 3 },
  statusPill: { alignSelf: 'flex-start', borderRadius: radii.pill, paddingHorizontal: 12, paddingVertical: 5 },
  statusText: { fontSize: 12.5, fontWeight: '700' },
  actionButton: {
    alignItems: 'center',
    backgroundColor: colors.primaryDark,
    borderRadius: radii.pill,
    paddingVertical: 12,
  },
  actionText: { color: colors.lime, fontWeight: '800', fontSize: 15 },
  link: { color: colors.primaryMid, fontWeight: '700', fontSize: 14 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  toggleTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  toggleSub: { fontSize: 12.5, color: colors.subtitle, marginTop: 2 },
  warn: { fontSize: 12.5, color: '#8A5A00', fontWeight: '600' },
  links: { gap: 10 },
  error: { color: colors.error, fontSize: 14, fontWeight: '600' },
  notice: {
    color: colors.primaryDark,
    backgroundColor: colors.lightGreen,
    borderRadius: radii.md,
    padding: 12,
    fontSize: 13,
    overflow: 'hidden',
  },
});
