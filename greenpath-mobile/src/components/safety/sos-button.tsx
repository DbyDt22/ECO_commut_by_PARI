// SOS entry button on the live-trip screen. One tap opens the SOS screen,
// which gives 3 seconds to cancel before anything is sent (proposal: "SOS
// screen with 3-second confirmation"), so a pocket press does nothing on
// its own. Plain Pressable + Reanimated, no GestureDetector.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';

const SOS_RED = '#C62828';

type Props = {
  onPress: () => void;
};

export default function SosButton({ onPress }: Props) {
  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Emergency SOS. Opens the SOS screen."
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          onPress();
        }}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Ionicons name="alert-circle" size={28} color="#FFFFFF" />
        <Text style={styles.label}>SOS</Text>
      </Pressable>
      <Text style={styles.hint}>Tap for SOS. You get 3 s to cancel.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    gap: 8,
  },
  button: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: SOS_RED,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 6,
    borderColor: '#F7C9C4',
  },
  pressed: { transform: [{ scale: 0.95 }], opacity: 0.9 },
  label: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: 2,
  },
  hint: {
    color: '#7A3A3A',
    fontSize: 12,
    fontWeight: '600',
  },
});
