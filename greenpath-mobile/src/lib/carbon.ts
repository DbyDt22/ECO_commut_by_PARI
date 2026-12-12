// Module 3 carbon: types for GET /api/carbon/summary, kg/g formatting,
// and the fuel / size choices for a vehicle (they pick its emission
// factor).

export type FuelType = 'petrol' | 'diesel' | 'hybrid' | 'electric' | 'unknown';
export type VehicleClass = 'auto' | 'car_small' | 'car_medium' | 'car_large' | 'van' | 'bus_small' | 'bus';

export const FUEL_OPTIONS: Array<{ value: FuelType; label: string }> = [
  { value: 'petrol', label: 'Petrol' },
  { value: 'diesel', label: 'Diesel' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'electric', label: 'Electric' },
  { value: 'unknown', label: 'Not sure' },
];

export const CLASS_OPTIONS: Array<{ value: VehicleClass; label: string }> = [
  { value: 'auto', label: 'From seats' },
  { value: 'car_small', label: 'Small car' },
  { value: 'car_medium', label: 'Medium car' },
  { value: 'car_large', label: 'Large car / SUV' },
  { value: 'van', label: 'Van' },
  { value: 'bus_small', label: 'Small bus' },
  { value: 'bus', label: 'Large bus' },
];

export const fuelLabel = (v: string) => FUEL_OPTIONS.find((o) => o.value === v)?.label ?? v;
export const classLabel = (v: string) =>
  v === 'car_average' ? 'Car' : (CLASS_OPTIONS.find((o) => o.value === v)?.label ?? v);

export type CarbonTrip = {
  tripId: string;
  role: 'driver' | 'passenger';
  completedAt: string;
  rideType: 'carpool' | 'shuttle';
  passengers: number;
  vehicle: string;
  vehicleClass: string;
  fuelType: string;
  approximate: boolean;
  soloKm: number;
  footprintKg: number;
  baselineKg: number;
  avoidedKg: number;
};

export type CarbonSummary = {
  totals: {
    trips: number;
    tripsDriven: number;
    footprintKg: number;
    baselineKg: number;
    avoidedKg: number;
    soloKm: number;
    reductionPercent: number | null;
  };
  thisMonth: { trips: number; avoidedKg: number };
  monthly: Array<{ month: string; avoidedKg: number; footprintKg: number; trips: number }>;
  recent: CarbonTrip[];
  company: { monthTrips: number; monthAvoidedKg: number; monthEmissionsKg: number };
  method: { factorSet: string | null; baseline: string };
};

// 0.734 -> "734 g", 9.105 -> "9.1 kg", 1234.5 -> "1.23 t"
export function formatCo2(kg: number): string {
  const abs = Math.abs(kg);
  if (abs >= 1000) return `${(kg / 1000).toFixed(2)} t`;
  if (abs >= 10) return `${Math.round(kg)} kg`;
  if (abs >= 1) return `${kg.toFixed(1)} kg`;
  return `${Math.round(kg * 1000)} g`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthLabel = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym;
