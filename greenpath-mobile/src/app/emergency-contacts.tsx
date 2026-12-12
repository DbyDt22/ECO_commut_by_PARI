// Module 4: up to 3 people who get emailed (with your location) when your
// SOS fires — whether you press it or the route detector raises it.
import { useCallback, useEffect, useState } from 'react';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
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
import { colors, radii, softShadow } from '../lib/theme';
import PrimaryButton from '../components/ui/primary-button';

type Contact = { id: string; name: string; phone: string; email: string };

export default function EmergencyContactsScreen() {
  const [token, setToken] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [max, setMax] = useState(3);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', email: '' });

  const load = useCallback(async () => {
    const stored = await getToken();
    if (!stored) {
      router.replace('/');
      return;
    }
    setToken(stored);
    const result = await apiRequest<{ contacts: Contact[]; max: number }>('/api/me/emergency-contacts', {
      token: stored,
    });
    if (result.ok) {
      setContacts(result.data.contacts);
      setMax(result.data.max);
      setError('');
    } else {
      setError(result.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function addContact() {
    if (!token) return;
    setSaving(true);
    const result = await apiRequest<{ contact: Contact }>('/api/me/emergency-contacts', {
      method: 'POST',
      token,
      body: form,
    });
    setSaving(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setContacts((current) => [...current, result.data.contact]);
    setForm({ name: '', phone: '', email: '' });
    setError('');
  }

  function confirmDelete(contact: Contact) {
    Alert.alert('Remove contact?', `${contact.name} will no longer be notified if you raise an SOS.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          if (!token) return;
          const result = await apiRequest(`/api/me/emergency-contacts/${contact.id}`, { method: 'DELETE', token });
          if (result.ok) {
            setContacts((current) => current.filter((c) => c.id !== contact.id));
          } else {
            setError(result.message);
          }
        },
      },
    ]);
  }

  const full = contacts.length >= max;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <KeyboardAvoidingView style={styles.safeArea} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Animated.View entering={FadeInDown.duration(350)} style={styles.headerRow}>
              <Pressable hitSlop={12} onPress={() => router.back()} style={styles.backButton}>
                <Ionicons name="chevron-back" size={22} color={colors.primaryDark} />
              </Pressable>
              <Text style={styles.heading}>Emergency contacts</Text>
            </Animated.View>

            <Text style={styles.subtitle}>
              If an SOS is raised on your trip, these people get an email with your last known location. Add
              an email so they can be reached; phone is shown in the alert.
            </Text>

            {loading ? (
              <ActivityIndicator size="large" color={colors.primaryMid} style={styles.loading} />
            ) : (
              <>
                {contacts.map((contact) => (
                  <Animated.View key={contact.id} layout={Layout} entering={FadeInUp.duration(300)} style={styles.contactCard}>
                    <View style={styles.avatar}>
                      <Text style={styles.avatarText}>{contact.name.charAt(0).toUpperCase()}</Text>
                    </View>
                    <View style={styles.flex}>
                      <Text style={styles.contactName}>{contact.name}</Text>
                      <Text style={styles.contactMeta}>
                        {[contact.phone, contact.email].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Pressable hitSlop={10} onPress={() => confirmDelete(contact)}>
                      <Ionicons name="trash-outline" size={20} color={colors.error} />
                    </Pressable>
                  </Animated.View>
                ))}

                {full ? (
                  <Text style={styles.subtitle}>You’ve added the maximum of {max} contacts.</Text>
                ) : (
                  <Animated.View entering={FadeInUp.duration(320)} style={styles.formCard}>
                    <Text style={styles.formTitle}>
                      Add a contact ({contacts.length}/{max})
                    </Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Name"
                      placeholderTextColor={colors.placeholder}
                      value={form.name}
                      onChangeText={(name) => setForm((f) => ({ ...f, name }))}
                      maxLength={100}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Phone (e.g. 077 123 4567)"
                      placeholderTextColor={colors.placeholder}
                      keyboardType="phone-pad"
                      value={form.phone}
                      onChangeText={(phone) => setForm((f) => ({ ...f, phone }))}
                      maxLength={25}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Email"
                      placeholderTextColor={colors.placeholder}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      value={form.email}
                      onChangeText={(email) => setForm((f) => ({ ...f, email }))}
                    />
                    <PrimaryButton
                      label={saving ? 'Saving…' : 'Add contact'}
                      onPress={addContact}
                      disabled={saving || form.name.trim().length < 2}
                    />
                  </Animated.View>
                )}
              </>
            )}

            {error ? <Text style={styles.error}>{error}</Text> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  safeArea: { flex: 1 },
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
  subtitle: { color: colors.subtitle, fontSize: 13, lineHeight: 19 },
  loading: { marginTop: 40 },
  contactCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    padding: 14,
    ...softShadow,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.lightGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.primaryDark, fontSize: 16, fontWeight: '800' },
  contactName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  contactMeta: { color: colors.subtitle, fontSize: 12, marginTop: 2 },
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
  error: { color: colors.error, fontSize: 13 },
});
