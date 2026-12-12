// Carpool | Shuttle switch at the top of Find a Ride — same look as the
// Home Passenger | Driver switch. Filters search results by ride type.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeIn } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import type { RideType } from '../../lib/travel-mode';
import { colors } from '../../lib/theme';

const ACTIVE_GRADIENT = ['#00443E', '#006052', '#8CF000'] as const;

export default function RideTypeToggle({ value, onChange }: { value: RideType; onChange: (value: RideType) => void }) {
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {(['carpool', 'shuttle'] as const).map((option) => {
        const active = option === value;
        const label = option === 'carpool' ? 'Carpool' : 'Shuttle';
        const iconColor = active ? '#FFFFFF' : '#6A8078';
        const content = (
          <View style={styles.inner}>
            <Ionicons name={option === 'carpool' ? 'car-outline' : 'bus-outline'} size={20} color={iconColor} />
            <Text style={[styles.label, active && styles.labelActive]}>{label}</Text>
          </View>
        );

        return (
          <Pressable
            key={option}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={styles.half}
            onPress={() => {
              if (active) return;
              Haptics.selectionAsync();
              onChange(option);
            }}
          >
            {active ? (
              <Animated.View entering={FadeIn.duration(180)} style={styles.activeShadow}>
                <LinearGradient
                  colors={ACTIVE_GRADIENT}
                  locations={[0, 0.55, 1]}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  style={styles.activePill}
                >
                  {content}
                </LinearGradient>
              </Animated.View>
            ) : (
              <View style={styles.inactivePill}>{content}</View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderRadius: 26,
    padding: 6,
    gap: 6,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
  },
  half: { flex: 1 },
  activeShadow: {
    borderRadius: 20,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 5,
  },
  activePill: { height: 50, borderRadius: 20, justifyContent: 'center' },
  inactivePill: { height: 50, borderRadius: 20, justifyContent: 'center' },
  inner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  label: { color: '#6A8078', fontSize: 17, fontWeight: '700' },
  labelActive: { color: '#FFFFFF' },
});
