import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, cardShadow } from '../../lib/theme';
import IconBadge from './icon-badge';

type ListRowProps = {
  icon: string;
  iconTone?: 'tint' | 'gradient';
  title: string;
  subtitle: string;
  onPress?: () => void;
  showChevron?: boolean;
  trailing?: React.ReactNode;
};

export default function ListRow({
  icon,
  iconTone = 'tint',
  title,
  subtitle,
  onPress,
  showChevron = true,
  trailing,
}: ListRowProps) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.row, pressed && onPress && styles.pressed]}
    >
      <IconBadge icon={icon} tone={iconTone} />

      <View style={styles.textWrap}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>

      {trailing}

      {showChevron && onPress ? (
        <Text style={styles.chevron}>›</Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: 14,
    gap: 12,
    ...cardShadow,
  },
  pressed: {
    opacity: 0.85,
  },
  textWrap: {
    flex: 1,
    gap: 2,
  },
  title: {
    color: colors.primaryDark,
    fontSize: 15,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.subtitle,
    fontSize: 12,
  },
  chevron: {
    color: colors.subtitle,
    fontSize: 22,
    fontWeight: '600',
  },
});
