// Shuttle seat map: "Front of shuttle" badge, driver + door row, then
// rows of 4 seats (A B | aisle | C D). Taken seats are greyed out and
// can't be pressed; selected seats are lime with a tick.
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { colors } from '../../lib/theme';
import { SEATS_PER_ROW, seatLabel } from '../../lib/seats';

type Props = {
  capacity: number;
  taken: number[];
  selected: number[];
  onToggle: (seat: number) => void;
};

export default function SeatMap({ capacity, taken, selected, onToggle }: Props) {
  const takenSet = new Set(taken);
  const selectedSet = new Set(selected);
  const rows = Math.ceil(capacity / SEATS_PER_ROW);

  function renderSeat(seat: number) {
    if (seat > capacity) return <View key={seat} style={styles.seatSlot} />;
    const isTaken = takenSet.has(seat);
    const isSelected = selectedSet.has(seat);
    const label = seatLabel(seat);

    return (
      <Pressable
        key={seat}
        disabled={isTaken}
        accessibilityRole="button"
        accessibilityLabel={`Seat ${label}${isTaken ? ', taken' : isSelected ? ', selected' : ', available'}`}
        accessibilityState={{ selected: isSelected, disabled: isTaken }}
        onPress={() => {
          Haptics.selectionAsync();
          onToggle(seat);
        }}
        style={({ pressed }) => [styles.seatSlot, pressed && !isTaken && styles.pressed]}
      >
        <View style={[styles.headrest, isTaken && styles.headrestTaken, isSelected && styles.headrestSelected]} />
        <View style={[styles.seat, isTaken && styles.seatTaken, isSelected && styles.seatSelected]}>
          {isSelected ? (
            <Ionicons name="checkmark" size={22} color={colors.primaryDark} />
          ) : (
            <Text style={[styles.seatText, isTaken && styles.seatTextTaken]}>{label}</Text>
          )}
        </View>
      </Pressable>
    );
  }

  return (
    <View>
      <View style={styles.card}>
        <View style={styles.cabinRow}>
          <View style={styles.wheel}>
            <MaterialCommunityIcons name="steering" size={26} color="#5E726B" />
          </View>
          <Text style={styles.driverText}>Driver</Text>
          <View style={styles.flex} />
          <View style={styles.doorPill}>
            <Text style={styles.doorText}>Door</Text>
          </View>
        </View>
        <View style={styles.divider} />

        {Array.from({ length: rows }, (_, rowIndex) => {
          const first = rowIndex * SEATS_PER_ROW + 1;
          return (
            <View key={rowIndex} style={styles.row}>
              <Text style={styles.rowNumber}>{rowIndex + 1}</Text>
              {renderSeat(first)}
              {renderSeat(first + 1)}
              <View style={styles.aisle} />
              {renderSeat(first + 2)}
              {renderSeat(first + 3)}
            </View>
          );
        })}
      </View>

      <View style={styles.frontBadge} pointerEvents="none">
        <Text style={styles.frontText}>FRONT OF SHUTTLE</Text>
      </View>

      <View style={styles.legend}>
        <LegendItem style={styles.seat} label="Available" />
        <LegendItem style={[styles.seat, styles.seatSelected]} label="Selected" />
        <LegendItem style={[styles.seat, styles.seatTaken]} label="Taken" />
      </View>
    </View>
  );
}

function LegendItem({ style, label }: { style: object; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[style, styles.legendSwatch]} />
      <Text style={styles.legendText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    marginTop: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 30,
    paddingHorizontal: 18,
    paddingTop: 30,
    paddingBottom: 18,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
  },
  frontBadge: {
    position: 'absolute',
    top: 0,
    alignSelf: 'center',
    backgroundColor: colors.primaryDark,
    borderRadius: 16,
    paddingHorizontal: 18,
    paddingVertical: 7,
  },
  frontText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 1.5 },
  cabinRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  wheel: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  driverText: { color: '#5E726B', fontSize: 16, fontWeight: '600' },
  doorPill: { backgroundColor: colors.lightGreen, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 8 },
  doorText: { color: colors.primaryMid, fontSize: 13, fontWeight: '700' },
  divider: {
    borderBottomWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#D5E2DC',
    marginTop: 14,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  rowNumber: { width: 20, color: '#8A9C95', fontSize: 14, fontWeight: '600' },
  aisle: { width: 18 },
  seatSlot: { flex: 1, alignItems: 'center', paddingHorizontal: 4 },
  pressed: { opacity: 0.7 },
  headrest: { width: '62%', height: 10, borderRadius: 5, backgroundColor: '#D3E7DD', marginBottom: -3, zIndex: 1 },
  headrestTaken: { backgroundColor: '#E1E6E4' },
  headrestSelected: { backgroundColor: '#7CC800' },
  seat: {
    width: '100%',
    height: 46,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#CFE3DA',
    backgroundColor: '#F1F8F5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  seatTaken: { backgroundColor: '#EEF1F0', borderColor: '#E1E6E4' },
  seatSelected: { backgroundColor: '#9AF000', borderColor: '#7CC800' },
  seatText: { color: colors.primaryDark, fontSize: 16, fontWeight: '700' },
  seatTextTaken: { color: '#A8B3AF' },
  legend: { flexDirection: 'row', justifyContent: 'center', gap: 18, marginTop: 14 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 18, height: 18, borderRadius: 5 },
  legendText: { color: '#5E726B', fontSize: 13 },
});
