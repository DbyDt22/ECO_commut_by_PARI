// Module 4 corporate verification, inside the app: sends a 6-digit code
// to the signed-in user's work email (POST /api/auth/otp/request) and
// confirms it (POST /api/auth/otp/verify). Offering or booking rides needs
// a verified email; SOS and safety settings never do.
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { apiRequest } from '../../lib/api';
import { colors, radii } from '../../lib/theme';
import PrimaryButton from '../ui/primary-button';

type Props = {
  visible: boolean;
  email: string;
  onClose: () => void;
  onVerified: () => void;
};

export default function VerifyEmailSheet({ visible, email, onClose, onVerified }: Props) {
  const [stage, setStage] = useState<'send' | 'code'>('send');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setStage('send');
      setCode('');
      setMessage('');
      setError('');
    }
  }, [visible]);

  async function sendCode() {
    setBusy(true);
    setError('');
    const result = await apiRequest<{ message: string }>('/api/auth/otp/request', { method: 'POST', body: { email } });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setStage('code');
    setMessage(`We sent a 6-digit code to ${email}.`);
  }

  async function confirm() {
    setBusy(true);
    setError('');
    const result = await apiRequest<{ message: string }>('/api/auth/otp/verify', {
      method: 'POST',
      body: { email, code: code.trim() },
    });
    setBusy(false);
    if (!result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setError(result.message);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onVerified();
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.wrap} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.backdrop} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <Text style={styles.title}>Verify your work email</Text>
          <Text style={styles.body}>
            Only verified employees can offer or book rides. This keeps everyone in the car someone from your company.
          </Text>
          {stage === 'send' ? (
            <>
              <Text style={styles.email}>{email}</Text>
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <PrimaryButton label={busy ? 'Sending…' : 'Send code'} onPress={sendCode} disabled={busy} />
            </>
          ) : (
            <>
              <Text style={styles.body}>{message}</Text>
              <TextInput
                style={styles.codeInput}
                value={code}
                onChangeText={(text) => setCode(text.replace(/[^0-9]/g, '').slice(0, 6))}
                keyboardType="number-pad"
                placeholder="000000"
                placeholderTextColor={colors.border}
                maxLength={6}
                autoFocus
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <PrimaryButton label={busy ? 'Checking…' : 'Verify'} onPress={confirm} disabled={busy || code.length !== 6} />
              <Pressable onPress={sendCode} disabled={busy} hitSlop={8}>
                <Text style={styles.link}>Send a new code</Text>
              </Pressable>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,30,26,0.45)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: 22,
    paddingBottom: 36,
    gap: 14,
  },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: colors.border },
  title: { fontSize: 20, fontWeight: '800', color: colors.primaryDark },
  body: { fontSize: 14, color: colors.subtitle, lineHeight: 20 },
  email: { fontSize: 16, fontWeight: '700', color: colors.text },
  codeInput: {
    borderWidth: 1.5,
    borderColor: colors.borderAlt,
    borderRadius: radii.md,
    paddingVertical: 14,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: 10,
    textAlign: 'center',
    color: colors.text,
  },
  error: { color: colors.error, fontSize: 14, fontWeight: '600' },
  link: { color: colors.primaryMid, fontSize: 14, fontWeight: '700', textAlign: 'center' },
});
