import { StyleSheet, Text, View } from 'react-native';
import { colors, radii } from '../../lib/theme';

type IconBadgeProps = {
  icon: string;
  tone?: 'tint' | 'gradient';
};

export default function IconBadge({ icon, tone = 'tint' }: IconBadgeProps) {
  return (
    <View
      style={[
        styles.badge,
        tone === 'gradient' ? styles.gradient : styles.tint,
      ]}
    >
      <Text style={styles.icon}>{icon}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    width: 42,
    height: 42,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tint: {
    backgroundColor: colors.lightGreen,
  },
  gradient: {
    backgroundColor: colors.primaryMid,
  },
  icon: {
    fontSize: 18,
  },
});
