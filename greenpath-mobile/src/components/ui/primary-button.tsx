import { Pressable, StyleSheet, Text } from 'react-native';
import { colors, radii } from '../../lib/theme';

type PrimaryButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'filled' | 'outline';
};

export default function PrimaryButton({
  label,
  onPress,
  disabled,
  variant = 'filled',
}: PrimaryButtonProps) {
  const isFilled = variant === 'filled';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        isFilled ? styles.filled : styles.outline,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <Text style={[styles.text, !isFilled && styles.outlineText]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 50,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  filled: {
    backgroundColor: colors.primaryDark,
  },
  outline: {
    borderWidth: 1,
    borderColor: colors.primaryMid,
    backgroundColor: 'transparent',
  },
  pressed: {
    opacity: 0.85,
  },
  text: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  outlineText: {
    color: colors.primaryMid,
  },
});
