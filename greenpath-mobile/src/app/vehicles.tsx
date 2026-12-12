// Driver: register the car(s) you'll offer seats in. A vehicle is needed
// before you can offer a ride. Riders never reach this screen (and the
// backend refuses them with 403 anyway).
//
// Module 3 carbon: each vehicle also has a fuel and a size. Together they
// pick the emission factor used for its trips' CO2e. Both can be changed
// later by tapping the vehicle ("Not sure" / "From seats" still work, the
// trips are just marked approximate).
import { useCallback, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeInUp, Layout } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { getToken } from '../lib/auth-token';
import { apiRequest } from '../lib/api';
import { handleSafetyBlocked } from '../lib/safety';
import { colors, radii, softShadow } from '../lib/theme';
import PrimaryButton from '../components/ui/primary-button';
import { CLASS_OPTIONS, classLabel, FUEL_OPTIONS, fuelLabel, FuelType, VehicleClass } from '../lib/carbon';

export type Vehicle = {
  id: string;
  plate: string;
  model: string;
  capacity: number;
  is_active: boolean;
  fuel_type: FuelType;
  vehicle_class: VehicleClass;
};

function Chips<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.chips}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => {
              Haptics.selectionAsync();
              onChange(o.value);
            }}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function describe(vehicle: Vehicle): string {
  const size = vehicle.vehicle_class === 'auto' ? '' : ` · ${classLabel(vehicle.vehicle_class)}`;
  return vehicle.fuel_type === 'unknown' ? `Fuel not set${size}` : `${fuelLabel(vehicle.fuel_type)}${size}`;
}

export default function VehiclesScreen() {
  // ?next=offer means "came here from Offer a ride with no vehicle yet".
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [plate, setPlate] = useState('');
  const [model, setModel] = useState('');
  const [seats, setSeats] = useState(3);
  const [fuel, setFuel] = useState<FuelType>('unknown');
  const [size, setSize] = useState<VehicleClass>('auto');
  // Inline fuel/size editor for an existing vehicle.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFuel, setEditFuel] = useState<FuelType>('unknown');
  const [editSize, setEditSize] = useState<VehicleClass>('auto');
  const [editSaving, setEditSaving] = useState(false);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) {
      router.replace('/');
      return;
    }
    const result = await apiRequest<{ vehicles: Vehicle[] }>('/api/vehicles/mine', { token });
    if (result.ok) {
      setVehicles(result.data.vehicles);
      setError('');
    } else {
      setError(result.message);
    }
    setLoading(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function addVehicle() {
    const token = await getToken();
    if (!token) return;
    setSaving(true);
    const result = await apiRequest<{ vehicle: Vehicle }>('/api/vehicles', {
      method: 'POST',
      token,
      body: { plate: plate.trim().toUpperCase(), model: model.trim(), capacity: seats, fuelType: fuel, vehicleClass: size },
    });
    setSaving(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      // Module 4: offering seats needs a verified work email.
      if (handleSafetyBlocked(result)) return;
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setVehicles((current) => [result.data.vehicle, ...current]);
    setPlate('');
    setModel('');
    setSeats(3);
    setFuel('unknown');
    setSize('auto');
    setError('');
    if (next === 'offer') router.replace('/offer-ride');
  }

  function startEdit(vehicle: Vehicle) {
    if (editingId === vehicle.id) {
      setEditingId(null);
      return;
    }
    setEditingId(vehicle.id);
    setEditFuel(vehicle.fuel_type ?? 'unknown');
    setEditSize(vehicle.vehicle_class ?? 'auto');
  }

  async function saveEdit(vehicleId: string) {
    const token = await getToken();
    if (!token) return;
    setEditSaving(true);
    const result = await apiRequest<{ vehicle: Vehicle }>(`/api/vehicles/${vehicleId}`, {
      method: 'PATCH',
      token,
      body: { fuelType: editFuel, vehicleClass: editSize },
    });
    setEditSaving(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setVehicles((current) => current.map((v) => (v.id === vehicleId ? result.data.vehicle : v)));
    setEditingId(null);
    setError('');
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
              <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
                <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
              </Pressable>
              <Text style={styles.heading}>My vehicles</Text>
            </Animated.View>

            {next === 'offer' ? (
              <Text style={styles.banner}>Add your car first, then you can offer a ride.</Text>
            ) : null}

            {loading ? (
              <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
            ) : (
              vehicles.map((vehicle) => (
                <Animated.View key={vehicle.id} layout={Layout} entering={FadeInUp.duration(300)} style={styles.vehicleCard}>
                  <Pressable onPress={() => startEdit(vehicle)} style={styles.vehicleRow}>
                    <View style={styles.vehicleIcon}>
                      <Ionicons name={vehicle.capacity >= 8 ? 'bus' : 'car'} size={22} color={colors.primaryMid} />
                    </View>
                    <View style={styles.flex}>
                      <Text style={styles.vehiclePlate}>{vehicle.plate}</Text>
                      <Text style={styles.vehicleMeta}>
                        {vehicle.model || 'Car'} · {vehicle.capacity} seat{vehicle.capacity === 1 ? '' : 's'} for colleagues
                      </Text>
                      <Text style={[styles.vehicleFuel, vehicle.fuel_type === 'unknown' && styles.vehicleFuelMissing]}>
                        {describe(vehicle)}
                      </Text>
                    </View>
                    <Ionicons name={editingId === vehicle.id ? 'chevron-up' : 'create-outline'} size={18} color={colors.subtitle} />
                  </Pressable>
                  {editingId === vehicle.id ? (
                    <View style={styles.editBox}>
                      <Text style={styles.fieldLabel}>Fuel</Text>
                      <Chips options={FUEL_OPTIONS} value={editFuel} onChange={setEditFuel} />
                      <Text style={styles.fieldLabel}>Size</Text>
                      <Chips options={CLASS_OPTIONS} value={editSize} onChange={setEditSize} />
                      <Text style={styles.hint}>Used to work out the CO₂ of your trips. Past trips keep their figures.</Text>
                      <PrimaryButton
                        label={editSaving ? 'Saving…' : 'Save'}
                        onPress={() => saveEdit(vehicle.id)}
                        disabled={editSaving}
                      />
                    </View>
                  ) : null}
                </Animated.View>
              ))
            )}

            <Animated.View entering={FadeInUp.duration(320)} style={styles.formCard}>
              <Text style={styles.formTitle}>Add a vehicle</Text>
              <TextInput
                style={styles.input}
                placeholder="Number plate (e.g. CAB-1234)"
                placeholderTextColor={colors.placeholder}
                autoCapitalize="characters"
                value={plate}
                onChangeText={setPlate}
                maxLength={20}
              />
              <TextInput
                style={styles.input}
                placeholder="Model (e.g. Toyota Axio)"
                placeholderTextColor={colors.placeholder}
                value={model}
                onChangeText={setModel}
                maxLength={60}
              />
              <View style={styles.stepperRow}>
                <Text style={styles.stepperLabel}>Seats for colleagues</Text>
                <View style={styles.stepper}>
                  <Pressable hitSlop={8} onPress={() => setSeats((s) => Math.max(1, s - 1))} style={styles.stepButton}>
                    <Ionicons name="remove" size={18} color={colors.primaryDark} />
                  </Pressable>
                  <Text style={styles.stepValue}>{seats}</Text>
                  <Pressable hitSlop={8} onPress={() => setSeats((s) => Math.min(60, s + 1))} style={styles.stepButton}>
                    <Ionicons name="add" size={18} color={colors.primaryDark} />
                  </Pressable>
                </View>
              </View>
              <Text style={styles.hint}>Don't count yourself — only the seats you're offering.</Text>
              <Text style={styles.fieldLabel}>Fuel</Text>
              <Chips options={FUEL_OPTIONS} value={fuel} onChange={setFuel} />
              <Text style={styles.fieldLabel}>Size</Text>
              <Chips options={CLASS_OPTIONS} value={size} onChange={setSize} />
              <Text style={styles.hint}>Fuel and size set the CO₂ figure for your trips.</Text>
              <PrimaryButton
                label={saving ? 'Saving…' : 'Add vehicle'}
                onPress={addVehicle}
                disabled={saving || plate.trim().length === 0}
              />
            </Animated.View>

            {error ? <Text style={styles.error}>{error}</Text> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 60, gap: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10, gap: 10 },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
    ...softShadow,
  },
  heading: { color: colors.primaryDark, fontSize: 22, fontWeight: '700' },
  banner: {
    color: colors.primaryDark,
    backgroundColor: colors.lightGreen,
    borderRadius: radii.md,
    padding: 12,
    fontSize: 13,
    overflow: 'hidden',
  },
  loading: { marginTop: 30 },
  vehicleCard: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    padding: 14,
    gap: 12,
    ...softShadow,
  },
  vehicleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  vehicleFuel: { color: colors.primaryMid, fontSize: 12, fontWeight: '700', marginTop: 2 },
  vehicleFuelMissing: { color: '#B26B00' },
  editBox: { gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12 },
  fieldLabel: { color: colors.text, fontSize: 13, fontWeight: '700', marginTop: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: colors.background,
  },
  chipActive: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  chipText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  chipTextActive: { color: '#FFFFFF' },
  vehicleIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vehiclePlate: { color: colors.text, fontSize: 15, fontWeight: '800', letterSpacing: 0.5 },
  vehicleMeta: { color: colors.subtitle, fontSize: 12, marginTop: 2 },
  formCard: { backgroundColor: colors.card, borderRadius: radii.lg, padding: 18, gap: 10, ...softShadow },
  formTitle: { color: colors.primaryDark, fontSize: 15, fontWeight: '700' },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.background,
  },
  stepperRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepperLabel: { color: colors.text, fontSize: 14, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepValue: { color: colors.primaryDark, fontSize: 17, fontWeight: '800', minWidth: 22, textAlign: 'center' },
  hint: { color: colors.subtitle, fontSize: 12 },
  error: { color: colors.error, fontSize: 13 },
});
