// First-launch "How are you travelling?" bottom sheet
// (design/home-modes/1-mode-chooser-sheet.png). Shown over a blurred Home
// until the user picks Passenger or Driver; the choice only sets the
// default view — the Home switch flips between them anytime.
// Plain RN Modal + expo-blur (no gesture-handler, see the tab-bar fix).
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { TravelMode } from '../../lib/travel-mode';
import { colors } from '../../lib/theme';

export default function ModeSheet({ visible, onChoose }: { visible: boolean; onChoose: (mode: TravelMode) => void }) {
  const insets = useSafeAreaInsets();

  const choose = (mode: TravelMode) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onChoose(mode);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <BlurView intensity={30} tint="light" style={StyleSheet.absoluteFill} />
      <View style={styles.dim} />

      <View style={styles.bottom}>
        <Animated.View entering={FadeInDown.duration(380)} style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
          <View style={styles.handle} />
          <Text style={styles.title}>How are you travelling?</Text>
          <Text style={styles.subtitle}>
            Pick a mode to get started — you can switch anytime from the home screen.
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() => choose('passenger')}
            style={({ pressed }) => [styles.option, styles.passengerOption, pressed && styles.pressed]}
          >
            <View style={[styles.iconTile, styles.passengerTile]}>
              <Ionicons name="person-outline" size={28} color={colors.primaryMid} />
            </View>
            <View style={styles.optionText}>
              <Text style={styles.optionTitle}>Passenger</Text>
              <Text style={styles.optionDetail}>Find, match and book carpools or shuttle seats.</Text>
            </View>
            <Ionicons name="chevron-forward" size={22} color={colors.primaryMid} />
          </Pressable>

          <Pressable accessibilityRole="button" onPress={() => choose('driver')} style={({ pressed }) => [pressed && styles.pressed]}>
            <LinearGradient
              colors={['#004A42', '#006052']}
              start={{ x: 0, y: 0.5 }}
              end={{ x: 1, y: 0.5 }}
              style={[styles.option, styles.driverOption]}
            >
              <View style={[styles.iconTile, styles.driverTile]}>
                <MaterialCommunityIcons name="steering" size={30} color={colors.lime} />
              </View>
              <View style={styles.optionText}>
                <Text style={[styles.optionTitle, styles.white]}>Driver</Text>
                <Text style={[styles.optionDetail, styles.driverDetail]}>Publish a trip on your route and fill empty seats.</Text>
              </View>
              <Ionicons name="chevron-forward" size={22} color={colors.lime} />
            </LinearGradient>
          </Pressable>

          <Text style={styles.footer}>Your choice just sets your default — both are always one tap away.</Text>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0, 40, 34, 0.18)' },
  bottom: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    paddingHorizontal: 22,
    paddingTop: 12,
    gap: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 16,
  },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: '#D5DDD9', marginBottom: 10 },
  title: { color: colors.primaryDark, fontSize: 26, fontWeight: '800', textAlign: 'center' },
  subtitle: { color: '#5E726B', fontSize: 15, lineHeight: 21, textAlign: 'center', marginBottom: 6 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 16, borderRadius: 26, padding: 16, minHeight: 92 },
  passengerOption: { borderWidth: 1.5, borderColor: '#DDE7E2', backgroundColor: '#FFFFFF' },
  driverOption: {
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 14,
    elevation: 6,
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
  iconTile: { width: 58, height: 58, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  passengerTile: { backgroundColor: colors.lightGreen },
  driverTile: { backgroundColor: '#1B5E2A' },
  optionText: { flex: 1, gap: 3 },
  optionTitle: { color: '#1B302B', fontSize: 20, fontWeight: '800' },
  optionDetail: { color: '#5E726B', fontSize: 14, lineHeight: 19 },
  white: { color: '#FFFFFF' },
  driverDetail: { color: '#D3EDE5' },
  footer: { color: '#8A9C95', fontSize: 13, textAlign: 'center', marginTop: 2 },
});
