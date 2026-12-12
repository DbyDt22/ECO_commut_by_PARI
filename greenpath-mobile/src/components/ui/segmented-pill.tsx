import { Pressable, StyleSheet, Text } from 'react-native';
import { colors, radii } from '../../lib/theme';

type SegmentedPillProps = {
  label: string;
  selected: boolean;
  onPress: () => void;
};

export default function SegmentedPill({
  label,
  selected,
  onPress,
}: SegmentedPillProps) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.pill, selected && styles.selected]}
    >
      <Text style={[styles.text, selected && styles.selectedText]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: radii.pill,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  selected: {
    backgroundColor: colors.primaryDark,
    borderColor: colors.primaryDark,
  },
  text: {
    color: colors.subtitle,
    fontSize: 13,
    fontWeight: '700',
  },
  selectedText: {
    color: '#FFFFFF',
  },
});
