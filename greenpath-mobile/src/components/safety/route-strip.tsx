// Map-free route view: a horizontal track from pickup to drop-off with the
// vehicle marker at its real progress along the planned route. The track
// and marker change colour with the safety stage, so "off route" is
// visible at a glance even without a map.
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, radii } from '../../lib/theme';
import { formatDistance } from '../../lib/format';

export type SafetyStage = 'normal' | 'warning' | 'admin_alert' | 'sos';

export const STAGE_COLORS: Record<SafetyStage, string> = {
  normal: colors.primaryMid,
  warning: '#D99A00',
  admin_alert: '#E06A00',
  sos: '#C62828',
};

export const STAGE_LABELS: Record<SafetyStage, string> = {
  normal: 'On route',
  warning: 'Off route',
  admin_alert: 'Admins alerted',
  sos: 'SOS raised',
};

type Props = {
  fraction: number | null; // null = no position yet
  travelledMeters: number;
  totalMeters: number;
  stage: SafetyStage;
  fromLabel: string;
  toLabel: string;
};

export default function RouteStrip({ fraction, travelledMeters, totalMeters, stage, fromLabel, toLabel }: Props) {
  const color = STAGE_COLORS[stage];
  const percent = fraction === null ? 0 : Math.round(fraction * 100);

  return (
    <View style={styles.wrap}>
      <View style={styles.labels}>
        <Text style={styles.endLabel} numberOfLines={1}>{fromLabel}</Text>
        <Text style={styles.endLabel} numberOfLines={1}>{toLabel}</Text>
      </View>

      <View style={styles.trackArea}>
        <View style={styles.track} />
        <View style={[styles.trackDone, { width: `${percent}%`, backgroundColor: color }]} />
        <View style={[styles.endDot, styles.startDot]} />
        <View style={[styles.endDot, styles.finishDot]} />
        {fraction !== null ? (
          <View style={[styles.marker, { left: `${percent}%`, backgroundColor: color }]}>
            <Ionicons name="bus" size={14} color="#FFFFFF" />
          </View>
        ) : null}
      </View>

      <Text style={styles.caption}>
        {fraction === null
          ? 'Waiting for the vehicle’s first location…'
          : `${formatDistance(travelledMeters)} of ${formatDistance(totalMeters)} · ${percent}%`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 10,
  },
  labels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  endLabel: {
    flexShrink: 1,
    color: colors.subtitle,
    fontSize: 12,
    fontWeight: '600',
  },
  trackArea: {
    height: 30,
    justifyContent: 'center',
    marginHorizontal: 6,
  },
  track: {
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.border,
  },
  trackDone: {
    position: 'absolute',
    left: 0,
    height: 6,
    borderRadius: radii.pill,
  },
  endDot: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 3,
    backgroundColor: '#FFFFFF',
  },
  startDot: {
    left: -6,
    borderColor: colors.primaryMid,
  },
  finishDot: {
    right: -6,
    borderColor: colors.primaryDark,
  },
  marker: {
    position: 'absolute',
    marginLeft: -14,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  caption: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
});
