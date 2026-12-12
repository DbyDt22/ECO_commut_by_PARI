// Module 4: shared safety types and the prompts shown when the backend
// refuses something for a safety reason.
import { Alert } from 'react-native';
import { router } from 'expo-router';
import type { ApiResult } from './api';

export type WomenOnlyStatus = 'none' | 'pending' | 'approved' | 'rejected';

export type SafetyPreferences = {
  womenOnlyStatus: WomenOnlyStatus;
  womenOnlyRequestedAt: string | null;
  womenOnlyDecidedAt: string | null;
  preferWomenOnly: boolean;
  shareTripsWithContacts: boolean;
};

// Call after a failed request. Returns true if it showed a prompt.
//  - email_not_verified: offering/booking rides needs a verified work email
//  - women_only / women_only_not_approved: women-only access needs admin approval
export function handleSafetyBlocked(result: ApiResult<unknown>): boolean {
  if (result.ok) return false;
  if (result.code === 'email_not_verified') {
    Alert.alert('Verify your work email', result.message, [
      { text: 'Not now', style: 'cancel' },
      { text: 'Verify now', onPress: () => router.push({ pathname: '/safety-settings', params: { verify: '1' } }) },
    ]);
    return true;
  }
  if (result.code === 'women_only' || result.code === 'women_only_not_approved') {
    Alert.alert('Women-only rides', result.message, [
      { text: 'Not now', style: 'cancel' },
      { text: 'Safety settings', onPress: () => router.push('/safety-settings') },
    ]);
    return true;
  }
  return false;
}
