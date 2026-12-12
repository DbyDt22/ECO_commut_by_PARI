import { useEffect, useState } from 'react';
import { router } from 'expo-router';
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
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { getToken, clearToken } from '../../lib/auth-token';
import { apiRequest } from '../../lib/api';
import { colors, radii } from '../../lib/theme';
import PrimaryButton from '../../components/ui/primary-button';
import ListRow from '../../components/ui/list-row';

export default function AccountScreen() {
  const [profile, setProfile] = useState({
    fullName: '',
    email: '',
    phone: '',
    company: '',
  });

  const [draft, setDraft] = useState({ ...profile });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [role, setRole] = useState<'rider' | 'driver' | 'admin' | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      const token = await getToken();

      if (!token) {
        router.replace('/');
        return;
      }

      const result = await apiRequest<{
        user: {
          fullName: string;
          email: string;
          phone?: string;
          company?: string;
          role?: 'rider' | 'driver' | 'admin';
        };
      }>('/api/auth/me', { token });

      if (!result.ok) {
        if (result.unauthorized) {
          await clearToken();
          router.replace('/');
          return;
        }

        if (!cancelled) {
          setError(result.message);
        }
      } else if (!cancelled) {
        const loaded = {
          fullName: result.data.user.fullName ?? '',
          email: result.data.user.email ?? '',
          phone: result.data.user.phone ?? '',
          company: result.data.user.company ?? '',
        };

        setProfile(loaded);
        setDraft(loaded);
        setRole(result.data.user.role ?? null);
      }

      if (!cancelled) {
        setLoading(false);
      }
    }

    loadProfile();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleLogOut() {
    await clearToken();
    router.replace('/');
  }

  const initials = profile.fullName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join('')
    .toUpperCase();

  function startEditing() {
    setDraft({ ...profile });
    setError('');
    setEditing(true);
  }

  type ProfileState = typeof profile;

  async function saveProfile() {
    if (saving) {
      return;
    }

    if (!draft.fullName.trim()) {
      setError('Please enter your full name.');
      return;
    }

    const token = await getToken();

    if (!token) {
      router.replace('/');
      return;
    }

    setError('');
    setSaving(true);

    const result = await apiRequest<{
      user: { fullName: string; email: string; phone?: string; company?: string };
    }>('/api/auth/me', {
      method: 'PATCH',
      token,
      body: {
        fullName: draft.fullName.trim(),
        phone: draft.phone.trim(),
        company: draft.company.trim(),
      },
    });

    setSaving(false);

    if (!result.ok) {
      if (result.unauthorized) {
        await clearToken();
        router.replace('/');
        return;
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.message);
      return;
    }

    const saved: ProfileState = {
      fullName: result.data.user.fullName,
      email: result.data.user.email,
      phone: result.data.user.phone ?? '',
      company: result.data.user.company ?? '',
    };

    setProfile(saved);
    setDraft(saved);
    setEditing(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }

  function cancelEditing() {
    setError('');
    setEditing(false);
  }

  if (loading) {
    return (
      <View style={styles.screen}>
        <StatusBar style="light" />

        <View pointerEvents="none" style={styles.headerBackground}>
          <View style={styles.limeCircle} />
        </View>

        <SafeAreaView style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.primaryMid} />
          <Text style={styles.loadingText}>Loading profile...</Text>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />

      <View pointerEvents="none" style={styles.headerBackground}>
        <View style={styles.limeCircle} />
      </View>

      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <KeyboardAvoidingView
          style={styles.safeArea}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            <Animated.View entering={FadeInDown.duration(400)} style={styles.headingRow}>
              <Text style={styles.heading}>Account</Text>
            </Animated.View>

            <Animated.View
              entering={FadeInDown.duration(400).delay(60)}
              style={styles.avatar}
            >
              <Text style={styles.initials}>{initials || '?'}</Text>
            </Animated.View>

            <Animated.View
              entering={FadeInUp.duration(450).delay(120)}
              style={styles.card}
            >
              <Text style={styles.cardTitle}>
                {editing ? 'Edit Profile' : 'Your Profile'}
              </Text>

              <View style={styles.badge}>
                <Text style={styles.badgeText}>Authenticated</Text>
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Full Name</Text>

                {editing ? (
                  <TextInput
                    style={styles.input}
                    value={draft.fullName}
                    onChangeText={(fullName) => {
                      setDraft((current) => ({ ...current, fullName }));
                      setError('');
                    }}
                    placeholder="Your full name"
                    placeholderTextColor={colors.placeholder}
                    autoCapitalize="words"
                    autoComplete="name"
                    accessibilityLabel="Full name"
                    maxLength={100}
                  />
                ) : (
                  <Text style={styles.value}>{profile.fullName}</Text>
                )}
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Corporate Email</Text>
                <Text style={styles.value}>{profile.email}</Text>

                {editing ? (
                  <Text style={styles.helper}>
                    Email changes will require verification.
                  </Text>
                ) : null}
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Phone Number</Text>

                {editing ? (
                  <TextInput
                    style={styles.input}
                    value={draft.phone}
                    onChangeText={(phone) =>
                      setDraft((current) => ({ ...current, phone }))
                    }
                    placeholder="+94 XX XXX XXXX"
                    placeholderTextColor={colors.placeholder}
                    keyboardType="phone-pad"
                    autoComplete="tel"
                    accessibilityLabel="Phone number"
                    maxLength={25}
                  />
                ) : (
                  <Text style={styles.value}>
                    {profile.phone || 'Not added yet'}
                  </Text>
                )}
              </View>

              <View style={styles.field}>
                <Text style={styles.label}>Company</Text>

                {editing ? (
                  <TextInput
                    style={styles.input}
                    value={draft.company}
                    onChangeText={(company) =>
                      setDraft((current) => ({ ...current, company }))
                    }
                    placeholder="Your organization"
                    placeholderTextColor={colors.placeholder}
                    autoCapitalize="words"
                    accessibilityLabel="Company"
                    maxLength={100}
                  />
                ) : (
                  <Text style={styles.value}>
                    {profile.company || 'Not added yet'}
                  </Text>
                )}
              </View>

              {error ? (
                <Animated.Text
                  entering={FadeInDown.duration(250)}
                  accessibilityRole="alert"
                  style={styles.error}
                >
                  {error}
                </Animated.Text>
              ) : null}

              <View style={styles.primaryButtonWrap}>
                <PrimaryButton
                  label={
                    editing
                      ? saving
                        ? 'Saving...'
                        : 'Save Changes  ✓'
                      : 'Edit Profile  →'
                  }
                  onPress={editing ? saveProfile : startEditing}
                  disabled={saving}
                />
              </View>

              {editing ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={saving}
                  onPress={cancelEditing}
                  style={styles.cancelButton}
                >
                  <Text style={styles.linkText}>Cancel</Text>
                </Pressable>
              ) : null}

              <Text style={styles.previewNote}>
                Name, phone and company are saved to your account. Email is
                fixed and requires verification to change.
              </Text>
            </Animated.View>

            <View style={styles.safetySection}>
              <Text style={styles.safetyTitle}>Safety</Text>
              <ListRow
                icon="🛡️"
                title="Safety settings"
                subtitle="Email verification, women-only rides, ride sharing"
                onPress={() => router.push('/safety-settings')}
              />
              <ListRow
                icon="🚨"
                title="Emergency SOS"
                subtitle="Alert admins and your contacts with your location"
                onPress={() => router.push('/sos')}
              />
              <ListRow
                icon="🆘"
                title="Emergency contacts"
                subtitle="Who gets notified if an SOS is raised"
                onPress={() => router.push('/emergency-contacts')}
              />
              <ListRow
                icon="🚐"
                title="My trips (as driver)"
                subtitle="Start a trip and share live location"
                onPress={() => router.push('/driver-trips')}
              />

              {role === 'admin' ? (
                <ListRow
                  icon="🛡"
                  iconTone="gradient"
                  title="Safety alerts (admin)"
                  subtitle="Live SOS and route-deviation alerts"
                  onPress={() => router.push('/admin-alerts')}
                />
              ) : null}
            </View>

            <View style={styles.safetySection}>
              <Text style={styles.safetyTitle}>Rides</Text>
              <ListRow
                icon="👛"
                title="Wallet"
                subtitle="Balance, top-ups and ride fares"
                onPress={() => router.push('/wallet')}
              />
              <ListRow
                icon="🔍"
                title="Find a ride"
                subtitle="Book a seat in a colleague's car or shuttle"
                onPress={() => router.push('/services')}
              />
              <ListRow
                icon="🚗"
                title="Offer a ride"
                subtitle="Share the empty seats in your car"
                onPress={() => router.push('/offer-ride')}
              />
              <ListRow
                icon="🔧"
                title="My vehicles"
                subtitle="The cars you offer seats in"
                onPress={() => router.push('/vehicles')}
              />
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={handleLogOut}
              style={styles.exitButton}
            >
              <Text style={styles.linkText}>Log out</Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  safetySection: {
    gap: 10,
    marginTop: 22,
  },
  safetyTitle: {
    color: colors.primaryDark,
    fontSize: 16,
    fontWeight: '700',
  },
  roleNote: {
    color: colors.label,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  safeArea: {
    flex: 1,
  },
  headerBackground: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 290,
    backgroundColor: colors.headerBackground,
    overflow: 'hidden',
  },
  limeCircle: {
    position: 'absolute',
    top: -70,
    right: -80,
    width: 220,
    height: 220,
    borderRadius: 110,
    backgroundColor: colors.lime,
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  loadingText: {
    color: colors.primaryMid,
    fontSize: 16,
    fontWeight: '600',
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingBottom: 130,
  },
  headingRow: {
    marginTop: 12,
    alignItems: 'center',
  },
  heading: {
    color: '#FFFFFF',
    fontSize: 23,
    fontWeight: '700',
  },
  avatar: {
    alignSelf: 'center',
    width: 104,
    height: 104,
    borderRadius: 52,
    borderWidth: 6,
    borderColor: '#FFFFFF',
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    marginBottom: 22,
  },
  initials: {
    color: colors.primaryMid,
    fontSize: 32,
    fontWeight: '700',
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    padding: 24,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.1,
    shadowRadius: 18,
    elevation: 5,
  },
  cardTitle: {
    color: colors.primaryDark,
    fontSize: 25,
    fontWeight: '700',
    textAlign: 'center',
  },
  badge: {
    alignSelf: 'center',
    backgroundColor: colors.lightGreen,
    borderRadius: radii.pill,
    paddingHorizontal: 22,
    paddingVertical: 9,
    marginTop: 10,
    marginBottom: 8,
  },
  badgeText: {
    color: colors.primaryMid,
    fontSize: 12,
    fontWeight: '600',
  },
  field: {
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#D7E6DF',
  },
  label: {
    color: colors.label,
    fontSize: 13,
    marginBottom: 7,
  },
  value: {
    color: colors.primaryDark,
    fontSize: 16,
    fontWeight: '600',
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.borderAlt,
    borderRadius: radii.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.primaryDark,
  },
  helper: {
    color: colors.label,
    fontSize: 12,
    marginTop: 6,
  },
  error: {
    color: colors.errorAlt,
    fontSize: 13,
    marginTop: 14,
  },
  primaryButtonWrap: {
    marginTop: 24,
  },
  cancelButton: {
    alignSelf: 'center',
    padding: 12,
    marginTop: 8,
  },
  linkText: {
    color: colors.primaryMid,
    fontSize: 15,
    fontWeight: '600',
  },
  previewNote: {
    color: colors.label,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 16,
  },
  exitButton: {
    alignSelf: 'center',
    padding: 12,
    marginTop: 14,
  },
});
