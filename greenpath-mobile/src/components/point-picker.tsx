// Reusable origin/destination input: two numeric lat/lng fields plus a row
// of quick-pick chips for the known Colombo landmarks. Used by trip
// search, trip creation and the custom pickup/dropoff flow — built once
// here so all three stay visually and behaviorally identical (same
// validation, same chip row) rather than copy-pasted three times.
//
// No map is used here on purpose: the mobile app currently runs in plain
// Expo Go, and react-native-maps needs a custom dev client (native code),
// which isn't set up yet. This can be swapped for a real map picker later
// without changing the GeoPoint value it produces.
import { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { GeoPoint } from '../lib/api';
import { COLOMBO_LANDMARKS } from '../lib/landmarks';
import { colors } from '../lib/theme';

export type PointPickerProps = {
  label: string;
  value: GeoPoint | null;
  onChange: (point: GeoPoint | null) => void;
  disabled?: boolean;
};

function isValidLat(value: number): boolean {
  return Number.isFinite(value) && value >= -90 && value <= 90;
}

function isValidLng(value: number): boolean {
  return Number.isFinite(value) && value >= -180 && value <= 180;
}

export default function PointPicker({
  label,
  value,
  onChange,
  disabled,
}: PointPickerProps) {
  const [latText, setLatText] = useState(value ? String(value.lat) : '');
  const [lngText, setLngText] = useState(value ? String(value.lng) : '');

  function commit(nextLatText: string, nextLngText: string) {
    const lat = Number(nextLatText);
    const lng = Number(nextLngText);

    if (nextLatText.trim() === '' || nextLngText.trim() === '') {
      onChange(null);
      return;
    }

    if (isValidLat(lat) && isValidLng(lng)) {
      onChange({ lat, lng });
    } else {
      onChange(null);
    }
  }

  function selectLandmark(point: GeoPoint) {
    setLatText(String(point.lat));
    setLngText(String(point.lng));
    onChange(point);
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{label}</Text>

      <View style={styles.row}>
        <TextInput
          style={[styles.input, styles.coordInput]}
          value={latText}
          onChangeText={(text) => {
            setLatText(text);
            commit(text, lngText);
          }}
          placeholder="Latitude"
          placeholderTextColor={colors.placeholder}
          keyboardType="numbers-and-punctuation"
          editable={!disabled}
          accessibilityLabel={`${label} latitude`}
        />

        <TextInput
          style={[styles.input, styles.coordInput]}
          value={lngText}
          onChangeText={(text) => {
            setLngText(text);
            commit(latText, text);
          }}
          placeholder="Longitude"
          placeholderTextColor={colors.placeholder}
          keyboardType="numbers-and-punctuation"
          editable={!disabled}
          accessibilityLabel={`${label} longitude`}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
      >
        {COLOMBO_LANDMARKS.map((landmark) => {
          const selected =
            value?.lat === landmark.point.lat && value?.lng === landmark.point.lng;

          return (
            <Pressable
              key={landmark.name}
              accessibilityRole="button"
              disabled={disabled}
              onPress={() => selectLandmark(landmark.point)}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text
                style={[styles.chipText, selected && styles.chipTextSelected]}
              >
                {landmark.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginTop: 4,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 8,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
  },
  input: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 15,
    color: colors.text,
  },
  coordInput: {
    flex: 1,
  },
  chipRow: {
    gap: 8,
    marginTop: 10,
    paddingVertical: 2,
  },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: colors.card,
  },
  chipSelected: {
    backgroundColor: colors.primaryMid,
    borderColor: colors.primaryMid,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.primaryMid,
  },
  chipTextSelected: {
    color: '#FFFFFF',
  },
});
