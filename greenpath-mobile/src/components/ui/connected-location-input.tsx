import { StyleSheet, View } from 'react-native';
import { GeoPoint } from '../../lib/api';
import { colors, radii, cardShadow } from '../../lib/theme';
import PointPicker from '../point-picker';

type ConnectedLocationInputProps = {
  origin: GeoPoint | null;
  destination: GeoPoint | null;
  onChangeOrigin: (point: GeoPoint | null) => void;
  onChangeDestination: (point: GeoPoint | null) => void;
};

export default function ConnectedLocationInput({
  origin,
  destination,
  onChangeOrigin,
  onChangeDestination,
}: ConnectedLocationInputProps) {
  return (
    <View style={styles.card}>
      <PointPicker label="Pickup point" value={origin} onChange={onChangeOrigin} />

      <View style={styles.divider} />

      <PointPicker
        label="Destination"
        value={destination}
        onChange={onChangeDestination}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    padding: 20,
    ...cardShadow,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 20,
  },
});
