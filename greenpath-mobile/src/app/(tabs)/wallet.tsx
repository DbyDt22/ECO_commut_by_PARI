// Module 3: Wallet.
//
// How money moves (all real, from GET /api/wallet):
//  - Money in: a top-up (DEMO only: no payment gateway, no real money) or
//    a commute credit your employer adds from the admin dashboard.
//  - Rides are charged when the trip is COMPLETED. The fuel cost of the
//    route is shared: the direct route equally between the driver and every
//    passenger, plus any extra distance a passenger's own pickup/drop-off
//    adds, paid by that passenger. The driver receives the passengers'
//    shares.
//  - You can ride with LKR 0 (you pay after the ride). If a ride takes you
//    below zero, top up before booking the next one.
import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../../lib/auth-token';
import { apiRequest } from '../../lib/api';
import { colors, radii, softShadow } from '../../lib/theme';
import { formatDateTime, formatDistance } from '../../lib/format';
import {
  formatLkr,
  KIND_LABEL,
  LedgerEntry,
  LedgerKind,
  TripFareResponse,
  WalletResponse,
} from '../../lib/wallet';
import PrimaryButton from '../../components/ui/primary-button';

const QUICK_AMOUNTS = [500, 1000, 2000, 5000]; // LKR

const KIND_ICON: Record<LedgerKind, keyof typeof Ionicons.glyphMap> = {
  topup: 'add-circle-outline',
  employer_credit: 'briefcase-outline',
  ride_fare: 'car-outline',
  ride_earning: 'cash-outline',
};

export default function WalletScreen() {
  const [token, setToken] = useState<string | null>(null);
  const [wallet, setWallet] = useState<WalletResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [topUpOpen, setTopUpOpen] = useState(false);
  const [amountText, setAmountText] = useState('1000');
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [topUpError, setTopUpError] = useState('');

  const [fareTripId, setFareTripId] = useState<string | null>(null);
  const [fare, setFare] = useState<TripFareResponse | null>(null);
  const [fareError, setFareError] = useState('');

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);
    const result = await apiRequest<WalletResponse>('/api/wallet', { token: stored });
    if (result.ok) {
      setWallet(result.data);
      setError('');
    } else {
      setError(result.message);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function submitTopUp() {
    if (!token) return;
    const rupees = Number(amountText.replace(/,/g, ''));
    if (!Number.isFinite(rupees) || rupees <= 0) {
      setTopUpError('Enter an amount in rupees.');
      return;
    }
    setTopUpBusy(true);
    const result = await apiRequest<{ balanceCents: number }>('/api/wallet/topup', {
      method: 'POST',
      token,
      body: { amountCents: Math.round(rupees * 100) },
    });
    setTopUpBusy(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setTopUpError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setTopUpOpen(false);
    setTopUpError('');
    load();
  }

  async function openFare(tripId: string) {
    if (!token) return;
    setFareTripId(tripId);
    setFare(null);
    setFareError('');
    const result = await apiRequest<TripFareResponse>(`/api/trips/${tripId}/fare`, { token });
    if (result.ok) setFare(result.data);
    else setFareError(result.message);
  }

  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color={colors.primaryMid} />
      </View>
    );
  }

  const balance = wallet?.balanceCents ?? 0;
  const negative = balance < 0;
  const upcomingTotal = (wallet?.upcoming ?? []).reduce((sum, u) => sum + u.estimateCents, 0);

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load();
              }}
              tintColor={colors.primaryMid}
            />
          }
        >
          {/* No back chevron: Wallet is a bottom tab now, not a pushed screen. */}
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Text style={styles.heading}>Wallet</Text>
          </Animated.View>

          {/* Balance card */}
          <Animated.View entering={FadeInUp.duration(380)}>
            <LinearGradient
              colors={[colors.primaryDark, colors.primaryMid]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.balanceCard}
            >
              <View style={styles.balanceTop}>
                <Text style={styles.balanceLabel}>Balance</Text>
                <Ionicons name="wallet-outline" size={22} color={colors.lime} />
              </View>
              <Text style={[styles.balanceValue, negative && styles.balanceNegative]}>{formatLkr(balance)}</Text>
              {negative ? (
                <View style={styles.warnPill}>
                  <Ionicons name="alert-circle" size={15} color="#FFD3CB" />
                  <Text style={styles.warnText}>Below zero. Top up to book new rides.</Text>
                </View>
              ) : upcomingTotal > 0 ? (
                <Text style={styles.balanceSub}>
                  About {formatLkr(upcomingTotal)} due after your upcoming {wallet?.upcoming.length === 1 ? 'ride' : 'rides'}
                </Text>
              ) : (
                <Text style={styles.balanceSub}>Rides are charged when the trip is completed</Text>
              )}
              <Pressable
                onPress={() => {
                  setTopUpError('');
                  setTopUpOpen(true);
                }}
                style={({ pressed }) => [styles.topUpButton, pressed && styles.pressed]}
              >
                <Ionicons name="add" size={20} color={colors.primaryDark} />
                <Text style={styles.topUpText}>Top up</Text>
              </Pressable>
            </LinearGradient>
          </Animated.View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {/* Upcoming estimates */}
          {wallet && wallet.upcoming.length > 0 ? (
            <Animated.View entering={FadeInUp.duration(380).delay(60)} style={styles.section}>
              <Text style={styles.sectionTitle}>Upcoming rides (estimates)</Text>
              {wallet.upcoming.map((u) => (
                <Pressable
                  key={u.bookingId}
                  onPress={() => openFare(u.tripId)}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <View style={[styles.rowIcon, styles.rowIconNeutral]}>
                    <Ionicons name="time-outline" size={20} color={colors.primaryDark} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.rowTitle}>{u.vehiclePlate}</Text>
                    <Text style={styles.rowSub}>
                      {formatDateTime(u.departureTime)} · {u.riders} passenger{u.riders === 1 ? '' : 's'}
                    </Text>
                  </View>
                  <Text style={styles.estimate}>~{formatLkr(u.estimateCents)}</Text>
                </Pressable>
              ))}
              <Text style={styles.hint}>Tap a ride to see how its fuel cost is shared.</Text>
            </Animated.View>
          ) : null}

          {/* History */}
          <Animated.View entering={FadeInUp.duration(380).delay(120)} style={styles.section}>
            <Text style={styles.sectionTitle}>Activity</Text>
            {wallet && wallet.transactions.length === 0 ? (
              <Text style={styles.empty}>No transactions yet. Top up, or take a ride.</Text>
            ) : null}
            {wallet?.transactions.map((t) => (
              <TransactionRow key={t.id} entry={t} onPress={t.tripId ? () => openFare(t.tripId as string) : undefined} />
            ))}
          </Animated.View>

          {/* How it works */}
          <Animated.View entering={FadeInUp.duration(380).delay(160)} style={styles.infoCard}>
            <Text style={styles.infoTitle}>How fares work</Text>
            <Text style={styles.infoText}>
              Each ride shares the fuel cost of the route (carpool{' '}
              {formatLkr(wallet?.rates.carpoolPerKmCents ?? 0)}/km, shuttle{' '}
              {formatLkr(wallet?.rates.shuttlePerKmCents ?? 0)}/km). The direct route is split equally between
              the driver and every passenger. If your own pickup or drop-off makes the trip longer, you pay for
              that extra distance. Your share goes to the driver.
            </Text>
          </Animated.View>
        </ScrollView>
      </SafeAreaView>

      {/* Top-up sheet */}
      <Modal visible={topUpOpen} transparent animationType="slide" onRequestClose={() => setTopUpOpen(false)}>
        <KeyboardAvoidingView style={styles.modalWrap} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={styles.backdrop} onPress={() => setTopUpOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.handle} />
            <Text style={styles.sheetTitle}>Top up wallet</Text>
            <View style={styles.demoBadge}>
              <Ionicons name="flask-outline" size={14} color="#8A5A00" />
              <Text style={styles.demoText}>Demo top-up: no real money is charged</Text>
            </View>
            <View style={styles.chips}>
              {QUICK_AMOUNTS.map((amount) => {
                const selected = amountText === String(amount);
                return (
                  <Pressable
                    key={amount}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setAmountText(String(amount));
                    }}
                    style={[styles.chip, selected && styles.chipSelected]}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{amount.toLocaleString('en-US')}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.amountRow}>
              <Text style={styles.amountPrefix}>LKR</Text>
              <TextInput
                style={styles.amountInput}
                value={amountText}
                onChangeText={(text) => setAmountText(text.replace(/[^0-9.]/g, ''))}
                keyboardType="decimal-pad"
                maxLength={9}
              />
            </View>
            <Text style={styles.hint}>
              {formatLkr(wallet?.topupLimits.minCents ?? 10000)} to {formatLkr(wallet?.topupLimits.maxCents ?? 5000000)} per
              top-up, up to {formatLkr(wallet?.topupLimits.dailyMaxCents ?? 10000000)} a day.
            </Text>
            {topUpError ? <Text style={styles.error}>{topUpError}</Text> : null}
            <PrimaryButton label={topUpBusy ? 'Adding…' : 'Add money'} onPress={submitTopUp} disabled={topUpBusy} />
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Fare breakdown sheet */}
      <Modal visible={fareTripId !== null} transparent animationType="slide" onRequestClose={() => setFareTripId(null)}>
        <View style={styles.modalWrap}>
          <Pressable style={styles.backdrop} onPress={() => setFareTripId(null)} />
          <View style={styles.sheet}>
            <View style={styles.handle} />
            <Text style={styles.sheetTitle}>Fuel cost split</Text>
            {fareError ? <Text style={styles.error}>{fareError}</Text> : null}
            {!fare && !fareError ? <ActivityIndicator color={colors.primaryMid} style={styles.sheetLoading} /> : null}
            {fare ? <FareBreakdown data={fare} /> : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

function TransactionRow({ entry, onPress }: { entry: LedgerEntry; onPress?: () => void }) {
  const credit = entry.amountCents > 0;
  const detail =
    entry.kind === 'employer_credit'
      ? entry.note || (entry.createdByName ? `From ${entry.createdByName}` : 'From your employer')
      : entry.note || formatDateTime(entry.createdAt);
  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && onPress ? styles.pressed : null]}
    >
      <View style={[styles.rowIcon, credit ? styles.rowIconIn : styles.rowIconOut]}>
        <Ionicons name={KIND_ICON[entry.kind]} size={20} color={credit ? '#1D7A35' : colors.error} />
      </View>
      <View style={styles.flex}>
        <Text style={styles.rowTitle}>{KIND_LABEL[entry.kind]}</Text>
        <Text style={styles.rowSub} numberOfLines={1}>
          {detail}
          {entry.note || entry.kind === 'employer_credit' ? ` · ${formatDateTime(entry.createdAt)}` : ''}
        </Text>
      </View>
      <Text style={[styles.amount, credit ? styles.amountIn : styles.amountOut]}>
        {formatLkr(entry.amountCents, { sign: true })}
      </Text>
    </Pressable>
  );
}

function FareBreakdown({ data }: { data: TripFareResponse }) {
  const { fare } = data;
  const mine = data.access === 'rider' ? fare.riders[0] : null;
  return (
    <View style={styles.breakdown}>
      <Text style={styles.hint}>
        {data.estimate ? 'Estimate: final amount is charged when the trip completes.' : 'Charged when the trip completed.'}
      </Text>
      <Line label="Route" value={`${formatDistance(fare.routeMeters)} at ${formatLkr(fare.ratePerKmCents)}/km`} />
      <Line label="Trip fuel cost" value={formatLkr(fare.totalCents)} strong />
      <Line label="Shared by" value={`Driver + ${fare.passengerCount} passenger${fare.passengerCount === 1 ? '' : 's'}`} />
      {mine ? (
        <>
          <View style={styles.divider} />
          <Line label="Your equal share" value={formatLkr(mine.baseCents)} />
          <Line
            label="Your extra distance"
            value={mine.detourCents > 0 ? `${formatLkr(mine.detourCents)} (${formatDistance(mine.marginalDetourMeters)})` : 'None'}
          />
          <Line label="You pay" value={formatLkr(mine.totalCents)} strong />
        </>
      ) : (
        <>
          <View style={styles.divider} />
          {fare.riders.map((r) => (
            <Line
              key={r.bookingId}
              label={r.riderName}
              value={`${formatLkr(r.totalCents)}${r.detourCents > 0 ? ` (incl. ${formatLkr(r.detourCents)} detour)` : ''}`}
            />
          ))}
          <Line label="Driver's own share" value={formatLkr(fare.driverShareCents)} />
          <Line label="Driver receives" value={formatLkr(fare.totalCents - fare.driverShareCents)} strong />
        </>
      )}
    </View>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.line}>
      <Text style={[styles.lineLabel, strong && styles.lineStrong]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.lineValue, strong && styles.lineStrong]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  // 130 clears the floating tab bar, matching the other tab screens.
  content: { paddingHorizontal: 20, paddingBottom: 130, gap: 16 },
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

  balanceCard: { borderRadius: radii.lg, padding: 22, gap: 8 },
  balanceTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  balanceLabel: { color: '#BFE3D6', fontSize: 14, fontWeight: '600' },
  balanceValue: { color: '#FFFFFF', fontSize: 36, fontWeight: '800', letterSpacing: -0.5 },
  balanceNegative: { color: '#FFB4A6' },
  balanceSub: { color: '#BFE3D6', fontSize: 13 },
  warnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(197,61,40,0.35)',
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  warnText: { color: '#FFE4DE', fontSize: 12, fontWeight: '700' },
  topUpButton: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.lime,
    borderRadius: radii.pill,
    paddingVertical: 12,
  },
  topUpText: { color: colors.primaryDark, fontWeight: '800', fontSize: 16 },

  section: { gap: 10 },
  sectionTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    padding: 14,
    ...softShadow,
  },
  rowIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  rowIconNeutral: { backgroundColor: colors.lightGreen },
  rowIconIn: { backgroundColor: '#E3F6E7' },
  rowIconOut: { backgroundColor: '#FBE7E3' },
  rowTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  rowSub: { fontSize: 12.5, color: colors.subtitle, marginTop: 2 },
  amount: { fontSize: 15, fontWeight: '800' },
  amountIn: { color: '#1D7A35' },
  amountOut: { color: colors.error },
  estimate: { fontSize: 15, fontWeight: '700', color: colors.subtitle },
  empty: { color: colors.subtitle, fontSize: 14 },
  hint: { color: colors.subtitle, fontSize: 12.5 },
  error: { color: colors.error, fontSize: 14, fontWeight: '600' },

  infoCard: { backgroundColor: colors.lightGreen, borderRadius: radii.md, padding: 16, gap: 6 },
  infoTitle: { fontSize: 15, fontWeight: '800', color: colors.primaryDark },
  infoText: { fontSize: 13.5, lineHeight: 19, color: colors.text },

  modalWrap: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,30,26,0.45)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: 22,
    paddingBottom: 36,
    gap: 14,
  },
  sheetLoading: { marginVertical: 24 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: colors.border },
  sheetTitle: { fontSize: 20, fontWeight: '800', color: colors.primaryDark },
  demoBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    backgroundColor: '#FFF4D6',
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  demoText: { color: '#8A5A00', fontSize: 12, fontWeight: '700' },
  chips: { flexDirection: 'row', gap: 8 },
  chip: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  chipSelected: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  chipText: { fontWeight: '700', color: colors.text },
  chipTextSelected: { color: colors.lime },
  amountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderColor: colors.borderAlt,
    borderRadius: radii.md,
    paddingHorizontal: 14,
  },
  amountPrefix: { fontSize: 18, fontWeight: '700', color: colors.subtitle },
  amountInput: { flex: 1, fontSize: 24, fontWeight: '800', color: colors.text, paddingVertical: 12 },

  breakdown: { gap: 10 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  lineLabel: { flex: 1, color: colors.subtitle, fontSize: 14 },
  lineValue: { color: colors.text, fontSize: 14, fontWeight: '600', textAlign: 'right', flexShrink: 1 },
  lineStrong: { color: colors.primaryDark, fontWeight: '800', fontSize: 15 },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 2 },
});
