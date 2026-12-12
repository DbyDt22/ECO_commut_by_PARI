// One safety alert, coloured by level. Used on the live-trip screen and in
// the admin inbox (which passes action buttons as children).
import { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SafetyAlert } from '../../lib/realtime';
import { formatDateTime, formatDistance } from '../../lib/format';
import { colors, radii, softShadow } from '../../lib/theme';
import { STAGE_COLORS } from './route-strip';

const LEVEL_TITLES = {
  warning: 'Route warning',
  admin_alert: 'Admin alert',
  sos: 'SOS',
} as const;

// What happened, shown before the level (e.g. "Stopped too long · Admin alert").
const KIND_TITLES = {
  off_route: 'Off route',
  manual: 'SOS button',
  stall: 'Stopped too long',
  signal_lost: 'Signal lost',
  overdue: 'Trip overdue',
} as const;

const LEVEL_ICONS = {
  warning: 'warning-outline',
  admin_alert: 'shield-outline',
  sos: 'alert-circle',
} as const;

export default function AlertCard({ alert, children }: { alert: SafetyAlert; children?: ReactNode }) {
  const color = STAGE_COLORS[alert.level];
  const who =
    alert.source === 'manual'
      ? `Pressed by ${alert.raisedByName ?? 'a passenger'}`
      : 'Raised automatically';

  return (
    <View style={[styles.card, { borderLeftColor: color }, alert.status === 'resolved' && styles.resolved]}>
      <View style={styles.header}>
        <Ionicons name={LEVEL_ICONS[alert.level]} size={18} color={color} />
        <Text style={[styles.title, { color }]}>
          {alert.kind && alert.kind !== 'off_route' && alert.kind !== 'manual'
            ? `${KIND_TITLES[alert.kind]} · ${alert.level === 'warning' ? 'Warning' : LEVEL_TITLES[alert.level]}`
            : LEVEL_TITLES[alert.level]}
        </Text>
        <View style={styles.statusPill}>
          <Text style={styles.statusText}>{alert.status}</Text>
        </View>
      </View>

      {alert.message ? <Text style={styles.message}>{alert.message}</Text> : null}

      <Text style={styles.meta}>
        {who} · {formatDateTime(alert.createdAt)}
        {alert.vehiclePlate ? ` · ${alert.vehiclePlate}` : ''}
        {alert.deviationMeters !== null ? ` · ${formatDistance(alert.deviationMeters)} off route` : ''}
      </Text>

      {alert.location ? (
        <Text style={styles.meta}>
          {alert.location.lat.toFixed(5)}, {alert.location.lng.toFixed(5)}
        </Text>
      ) : null}

      {children ? <View style={styles.actions}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderLeftWidth: 5,
    padding: 14,
    gap: 6,
    ...softShadow,
  },
  resolved: {
    opacity: 0.6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 14,
    fontWeight: '800',
  },
  statusPill: {
    backgroundColor: colors.lightGreen,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  statusText: {
    color: colors.primaryDark,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'capitalize',
  },
  message: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 18,
  },
  meta: {
    color: colors.subtitle,
    fontSize: 12,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 6,
  },
});
