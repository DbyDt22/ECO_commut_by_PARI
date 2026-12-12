// Module 3: CO2 impact.
//
// Everything here is real, from GET /api/carbon/summary. Each completed
// shared trip is turned into CO2e when it finishes: road distance x the
// vehicle's emission factor (UK Government DESNZ 2026 factors, by size and
// fuel). Your FOOTPRINT is your share of that (same split as the fare).
// AVOIDED compares it with you driving alone over the same distance in an
// average car — the "solo baseline".
import { useCallback, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest } from '../lib/api';
import { colors, radii, softShadow } from '../lib/theme';
import { formatDateTime } from '../lib/format';
import { CarbonSummary, CarbonTrip, classLabel, formatCo2, fuelLabel, monthLabel } from '../lib/carbon';

const BAR = '#0A8A6A';

export default function ImpactScreen() {
  const [data, setData] = useState<CarbonSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [showMethod, setShowMethod] = useState(false);
  const [chartWidth, setChartWidth] = useState(0);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }
    const result = await apiRequest<CarbonSummary>('/api/carbon/summary', { token });
    if (result.ok) {
      setData(result.data);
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

  if (loading) {
    return (
      <View style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color={colors.primaryMid} />
      </View>
    );
  }

  const t = data?.totals;
  const months = data?.monthly ?? [];
  const current = months[months.length - 1];
  const selected = months.find((m) => m.month === selectedMonth) ?? current;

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
          <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
            <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
            </Pressable>
            <Text style={styles.heading}>CO₂ impact</Text>
          </Animated.View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          {/* Hero */}
          <Animated.View entering={FadeInUp.duration(380)}>
            <LinearGradient
              colors={[colors.primaryDark, colors.primaryMid]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.hero}
            >
              <View style={styles.heroTop}>
                <Text style={styles.heroLabel}>CO₂e avoided by sharing</Text>
                <Ionicons name="leaf" size={22} color={colors.lime} />
              </View>
              <Text style={styles.heroValue}>{t && t.trips > 0 ? formatCo2(t.avoidedKg) : '0 kg'}</Text>
              <Text style={styles.heroSub}>
                {t && t.trips > 0
                  ? `${t.reductionPercent != null ? `${t.reductionPercent}% less than driving alone · ` : ''}${t.trips} shared trip${t.trips === 1 ? '' : 's'}`
                  : 'Your first shared ride will show up here'}
              </Text>
              {data && data.thisMonth.trips > 0 ? (
                <View style={styles.monthPill}>
                  <Ionicons name="calendar-outline" size={14} color={colors.primaryDark} />
                  <Text style={styles.monthPillText}>
                    This month: {formatCo2(data.thisMonth.avoidedKg)} avoided · {data.thisMonth.trips} trip
                    {data.thisMonth.trips === 1 ? '' : 's'}
                  </Text>
                </View>
              ) : null}
            </LinearGradient>
          </Animated.View>

          {/* Three numbers */}
          {t && t.trips > 0 ? (
            <Animated.View entering={FadeInUp.duration(380).delay(60)} style={styles.stats}>
              <Stat icon="footsteps-outline" label="Your footprint" value={formatCo2(t.footprintKg)} />
              <Stat icon="car-outline" label="Driving alone" value={formatCo2(t.baselineKg)} />
              <Stat icon="navigate-outline" label="Distance shared" value={`${t.soloKm.toFixed(1)} km`} />
            </Animated.View>
          ) : null}

          {/* Monthly chart */}
          {months.length > 0 ? (
            <Animated.View entering={FadeInUp.duration(380).delay(120)} style={styles.card}>
              <View style={styles.cardHead}>
                <Text style={styles.cardTitle}>Avoided per month</Text>
                {selected ? (
                  <Text style={styles.cardValue}>
                    {monthLabel(selected.month)}: {formatCo2(selected.avoidedKg)}
                  </Text>
                ) : null}
              </View>
              <View onLayout={(e) => setChartWidth(Math.round(e.nativeEvent.layout.width))}>
                {chartWidth > 0 ? (
                  <MonthChart
                    width={chartWidth}
                    months={months}
                    selected={selected?.month ?? null}
                    onSelect={setSelectedMonth}
                  />
                ) : null}
              </View>
              {selected ? (
                <Text style={styles.chartNote}>
                  {selected.trips} trip{selected.trips === 1 ? '' : 's'} · your footprint {formatCo2(selected.footprintKg)}. Tap a
                  bar for that month.
                </Text>
              ) : null}
            </Animated.View>
          ) : null}

          {/* Recent trips */}
          {data && data.recent.length > 0 ? (
            <Animated.View entering={FadeInUp.duration(380).delay(160)} style={styles.card}>
              <Text style={styles.cardTitle}>Recent trips</Text>
              {data.recent.map((trip) => (
                <TripRow key={`${trip.tripId}-${trip.role}`} trip={trip} />
              ))}
            </Animated.View>
          ) : null}

          {/* Company */}
          {data && data.company.monthTrips > 0 ? (
            <Animated.View entering={FadeInUp.duration(380).delay(200)} style={styles.companyCard}>
              <Ionicons name="people" size={22} color={colors.lime} />
              <Text style={styles.companyText}>
                This month, everyone on GreenPath avoided {formatCo2(data.company.monthAvoidedKg)} of CO₂e across{' '}
                {data.company.monthTrips} shared trip{data.company.monthTrips === 1 ? '' : 's'}.
              </Text>
            </Animated.View>
          ) : null}

          {/* Method */}
          <Pressable onPress={() => setShowMethod((v) => !v)} style={styles.card}>
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>How this is calculated</Text>
              <Ionicons name={showMethod ? 'chevron-up' : 'chevron-down'} size={18} color={colors.subtitle} />
            </View>
            {showMethod ? (
              <View style={styles.methodBody}>
                <Text style={styles.methodText}>
                  • Trip CO₂e = road distance × the vehicle's emission factor ({data?.method.factorSet ?? 'DESNZ'} kg CO₂e per
                  km, by vehicle size and fuel). Electric vehicles use the Sri Lankan grid.
                </Text>
                <Text style={styles.methodText}>
                  • Your footprint is your share of the trip, split the same way as the fare.
                </Text>
                <Text style={styles.methodText}>• Driving alone: {data?.method.baseline}</Text>
                <Text style={styles.methodText}>
                  • A trip marked ≈ used an approximate factor because the vehicle's fuel or size wasn't given.
                </Text>
              </View>
            ) : null}
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function Stat({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Ionicons name={icon} size={18} color={colors.primaryMid} />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function MonthChart({
  width,
  months,
  selected,
  onSelect,
}: {
  width: number;
  months: CarbonSummary['monthly'];
  selected: string | null;
  onSelect: (month: string) => void;
}) {
  const height = 150;
  const labelSpace = 20;
  const plot = height - labelSpace - 6;
  const max = Math.max(...months.map((m) => m.avoidedKg), 0);
  const min = Math.min(...months.map((m) => m.avoidedKg), 0);
  const span = max - min || 1;
  const zeroY = 6 + (max / span) * plot;
  const slot = width / months.length;
  const barWidth = Math.min(28, slot * 0.5);

  return (
    <View>
      <Svg width={width} height={height}>
        <Line x1={0} x2={width} y1={zeroY} y2={zeroY} stroke={colors.border} strokeWidth={1} />
        {months.map((m, i) => {
          const h = (Math.abs(m.avoidedKg) / span) * plot;
          const x = i * slot + (slot - barWidth) / 2;
          const y = m.avoidedKg >= 0 ? zeroY - h : zeroY;
          const isSelected = m.month === selected;
          return [
            <Rect
              key={`b-${m.month}`}
              x={x}
              y={y}
              width={barWidth}
              height={Math.max(h, m.trips > 0 ? 2 : 0)}
              rx={4}
              fill={isSelected ? colors.primaryDark : BAR}
              opacity={selected && !isSelected ? 0.55 : 1}
            />,
            <SvgText
              key={`l-${m.month}`}
              x={i * slot + slot / 2}
              y={height - 4}
              fontSize={11}
              fontWeight={isSelected ? '700' : '400'}
              fill={isSelected ? colors.text : colors.subtitle}
              textAnchor="middle"
            >
              {monthLabel(m.month)}
            </SvgText>,
          ];
        })}
      </Svg>
      {/* Tap targets wider than the bars */}
      <View style={[StyleSheet.absoluteFill, styles.hitRow]}>
        {months.map((m) => (
          <Pressable key={m.month} style={styles.flex} onPress={() => onSelect(m.month)} accessibilityLabel={`${monthLabel(m.month)}: ${formatCo2(m.avoidedKg)} avoided`} />
        ))}
      </View>
    </View>
  );
}

function TripRow({ trip }: { trip: CarbonTrip }) {
  const saved = trip.avoidedKg >= 0;
  return (
    <View style={styles.tripRow}>
      <View style={styles.tripIcon}>
        <Ionicons name={trip.rideType === 'shuttle' ? 'bus-outline' : 'car-outline'} size={20} color={colors.primaryMid} />
      </View>
      <View style={styles.flex}>
        <Text style={styles.tripTitle} numberOfLines={1}>
          {trip.vehicle}
        </Text>
        <Text style={styles.tripMeta} numberOfLines={1}>
          {formatDateTime(trip.completedAt)} · {trip.role === 'driver' ? 'You drove' : `${trip.soloKm.toFixed(1)} km`} ·{' '}
          {fuelLabel(trip.fuelType)} {classLabel(trip.vehicleClass).toLowerCase()}
          {trip.approximate ? ' ≈' : ''}
        </Text>
      </View>
      <View style={styles.tripRight}>
        <Text style={[styles.tripSaved, !saved && styles.tripAdded]}>
          {saved ? '−' : '+'}
          {formatCo2(Math.abs(trip.avoidedKg))}
        </Text>
        <Text style={styles.tripFoot}>{formatCo2(trip.footprintKg)} yours</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center' },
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
  error: { color: colors.error, fontSize: 13 },

  hero: { borderRadius: radii.lg, padding: 20, gap: 4 },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  heroLabel: { color: '#BFD9CF', fontSize: 14, fontWeight: '600' },
  heroValue: { color: '#FFFFFF', fontSize: 40, fontWeight: '800', marginTop: 4 },
  heroSub: { color: '#D6ECE4', fontSize: 13 },
  monthPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 12,
    backgroundColor: colors.lime,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  monthPillText: { color: colors.primaryDark, fontSize: 12, fontWeight: '700' },

  stats: { flexDirection: 'row', gap: 10 },
  stat: { flex: 1, backgroundColor: colors.card, borderRadius: radii.md, padding: 12, gap: 4, ...softShadow },
  statValue: { color: colors.text, fontSize: 17, fontWeight: '800' },
  statLabel: { color: colors.subtitle, fontSize: 11 },

  card: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 16, gap: 10, ...softShadow },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { color: colors.primaryDark, fontSize: 15, fontWeight: '700' },
  cardValue: { color: colors.text, fontSize: 13, fontWeight: '700' },
  chartNote: { color: colors.subtitle, fontSize: 12 },
  hitRow: { flexDirection: 'row' },

  tripRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  tripIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tripTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  tripMeta: { color: colors.subtitle, fontSize: 12, marginTop: 1 },
  tripRight: { alignItems: 'flex-end' },
  tripSaved: { color: colors.primaryMid, fontSize: 14, fontWeight: '800' },
  tripAdded: { color: colors.error },
  tripFoot: { color: colors.subtitle, fontSize: 11 },

  companyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.primaryDark,
    borderRadius: radii.lg,
    padding: 16,
  },
  companyText: { flex: 1, color: '#FFFFFF', fontSize: 13, lineHeight: 19 },

  methodBody: { gap: 6 },
  methodText: { color: colors.text, fontSize: 13, lineHeight: 19 },
});
