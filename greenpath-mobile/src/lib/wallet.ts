// Module 3 wallet: shared types, LKR formatting, and the "your balance is
// below zero" prompt used wherever a booking can be refused.
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { ApiResult } from './api';

export type LedgerKind = 'topup' | 'employer_credit' | 'ride_fare' | 'ride_earning';

export type LedgerEntry = {
  id: string;
  amountCents: number;
  kind: LedgerKind;
  tripId: string | null;
  note: string;
  createdAt: string;
  createdByName: string | null;
};

export type UpcomingFare = {
  bookingId: string;
  tripId: string;
  departureTime: string;
  status: string;
  vehiclePlate: string;
  estimateCents: number;
  riders: number;
};

export type WalletResponse = {
  currency: string;
  balanceCents: number;
  transactions: LedgerEntry[];
  upcoming: UpcomingFare[];
  rates: { carpoolPerKmCents: number; shuttlePerKmCents: number };
  topupLimits: { minCents: number; maxCents: number; dailyMaxCents: number };
};

export type FareRider = {
  bookingId: string;
  riderId: string;
  riderName: string;
  baseCents: number;
  detourCents: number;
  totalCents: number;
  marginalDetourMeters: number;
  shapleyTotalCents: number;
};

export type TripFareResponse = {
  currency: string;
  settled: boolean;
  estimate: boolean;
  access: 'driver' | 'rider' | 'admin';
  fare: {
    totalCents: number;
    directCents: number;
    detourCents: number;
    driverShareCents: number;
    routeMeters: number;
    ratePerKmCents: number;
    shapleyComputed: boolean;
    passengerCount: number;
    riders: FareRider[];
  };
};

// 123456 -> "LKR 1,234.56"; whole rupees drop the ".00".
export function formatLkr(cents: number, options: { sign?: boolean } = {}): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const rupees = Math.floor(abs / 100).toLocaleString('en-US');
  const rest = abs % 100;
  const body = rest === 0 ? rupees : `${rupees}.${String(rest).padStart(2, '0')}`;
  const sign = negative ? '−' : options.sign && cents > 0 ? '+' : '';
  return `${sign}LKR ${body}`;
}

export const KIND_LABEL: Record<LedgerKind, string> = {
  topup: 'Top-up',
  employer_credit: 'Employer credit',
  ride_fare: 'Ride fare',
  ride_earning: 'Fuel share received',
};

// Call after a failed booking request. Returns true if it handled it.
export function handleWalletBlocked(result: ApiResult<unknown>): boolean {
  if (result.ok || result.code !== 'wallet_negative') return false;
  Alert.alert('Top up your wallet', result.message, [
    { text: 'Not now', style: 'cancel' },
    { text: 'Open wallet', onPress: () => router.push('/wallet') },
  ]);
  return true;
}
