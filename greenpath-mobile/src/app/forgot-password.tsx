import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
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

type Step = 'email' | 'reset';

export default function ForgotPasswordScreen() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [resendAt, setResendAt] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const resendSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000));

  async function requestCode(cleanedEmail: string) {
    const apiUrl = process.env.EXPO_PUBLIC_API_URL;

    if (!apiUrl) {
      setError('The API address has not been configured.');
      return false;
    }

    try {
      const response = await fetch(
        `${apiUrl}/api/auth/password/request-reset`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ email: cleanedEmail }),
        },
      );

      const data = (await response.json()) as {
        message?: string;
        retryAfterSeconds?: number;
      };

      if (response.status === 429 && data.retryAfterSeconds) {
        setResendAt(Date.now() + data.retryAfterSeconds * 1000);
        return true;
      }

      if (!response.ok) {
        setError(data.message || 'Unable to send a reset code.');
        return false;
      }

      setResendAt(Date.now() + 30 * 1000);
      return true;
    } catch (requestError) {
      console.error('Password reset request failed:', requestError);
      setError(
        'Cannot connect to the backend. Check your Wi-Fi, API address and backend server.',
      );
      return false;
    }
  }

  async function handleRequestReset() {
    if (submitting) {
      return;
    }

    const cleanedEmail = email.trim();

    if (!cleanedEmail) {
      setError('Please enter your corporate email address.');
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    setError('');
    setSubmitting(true);

    const ok = await requestCode(cleanedEmail);

    setSubmitting(false);

    if (ok) {
      setStep('reset');
    }
  }

  async function handleResend() {
    if (submitting || resendSeconds > 0) {
      return;
    }

    setError('');
    setSubmitting(true);
    await requestCode(email.trim());
    setSubmitting(false);
  }

  async function handleSubmitNewPassword() {
    if (submitting) {
      return;
    }

    if (code.length !== 6) {
      setError('Please enter all six digits.');
      return;
    }

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    const apiUrl = process.env.EXPO_PUBLIC_API_URL;

    if (!apiUrl) {
      setError('The API address has not been configured.');
      return;
    }

    setError('');
    setSubmitting(true);

    try {
      const response = await fetch(`${apiUrl}/api/auth/password/reset`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: email.trim(),
          code,
          newPassword,
        }),
      });

      const data = (await response.json()) as { message?: string };

      if (!response.ok) {
        setError(data.message || 'Unable to reset the password.');
        return;
      }

      Alert.alert(
        'Password updated',
        'Your password has been reset. Please sign in with your new password.',
        [{ text: 'Go to sign in', onPress: () => router.replace('/') }],
      );
    } catch (requestError) {
      console.error('Password reset failed:', requestError);
      setError(
        'Cannot connect to the backend. Check your Wi-Fi, API address and backend server.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleBack() {
    if (step === 'reset') {
      setStep('email');
      setError('');
      return;
    }

    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />

      <View pointerEvents="none" style={styles.decorativeCircle} />

      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          style={styles.safeArea}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.card}>
              <View style={styles.iconCircle}>
                <Text style={styles.icon}>{step === 'email' ? '✉' : '🔑'}</Text>
              </View>

              <Text style={styles.title}>
                {step === 'email' ? 'Forgot password?' : 'Reset your password'}
              </Text>

              <Text style={styles.subtitle}>
                {step === 'email'
                  ? 'Enter your corporate email to request a password reset.'
                  : `Enter the six-digit code sent for ${email.trim()} and choose a new password.`}
              </Text>

              <View style={styles.divider} />

              {step === 'email' ? (
                <>
                  <Text style={styles.label}>Corporate Email</Text>

                  <TextInput
                    style={[styles.input, error ? styles.inputError : undefined]}
                    value={email}
                    onChangeText={(value) => {
                      setEmail(value);
                      setError('');
                    }}
                    placeholder="name@company.com"
                    placeholderTextColor="#94A3B8"
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    textContentType="emailAddress"
                    accessibilityLabel="Corporate email address"
                    returnKeyType="done"
                    onSubmitEditing={handleRequestReset}
                    editable={!submitting}
                  />

                  {error ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {error}
                    </Text>
                  ) : null}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: submitting }}
                    onPress={handleRequestReset}
                    disabled={submitting}
                    style={styles.button}
                  >
                    <LinearGradient
                      colors={['#00443E', '#006052', '#8CF000']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={styles.gradient}
                    >
                      <Text style={styles.buttonText}>
                        {submitting ? 'Sending...' : 'Request Password Reset →'}
                      </Text>
                    </LinearGradient>
                  </Pressable>

                  <Text style={styles.previewNote}>
                    If that email is registered, you will get a reset code.
                  </Text>
                </>
              ) : (
                <>
                  <Text style={styles.label}>Reset Code</Text>

                  <TextInput
                    style={[
                      styles.input,
                      styles.codeInput,
                      error ? styles.inputError : undefined,
                    ]}
                    value={code}
                    onChangeText={(value) => {
                      setCode(value.replace(/\D/g, '').slice(0, 6));
                      setError('');
                    }}
                    placeholder="000000"
                    placeholderTextColor="#94A3B8"
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoComplete="one-time-code"
                    maxLength={6}
                    accessibilityLabel="Six-digit reset code"
                    editable={!submitting}
                  />

                  <Text style={[styles.label, styles.fieldSpacing]}>
                    New Password
                  </Text>

                  <TextInput
                    style={styles.input}
                    value={newPassword}
                    onChangeText={(value) => {
                      setNewPassword(value);
                      setError('');
                    }}
                    placeholder="At least 8 characters"
                    placeholderTextColor="#94A3B8"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="newPassword"
                    accessibilityLabel="New password"
                    editable={!submitting}
                  />

                  <Text style={[styles.label, styles.fieldSpacing]}>
                    Confirm New Password
                  </Text>

                  <TextInput
                    style={styles.input}
                    value={confirmPassword}
                    onChangeText={(value) => {
                      setConfirmPassword(value);
                      setError('');
                    }}
                    placeholder="Re-enter new password"
                    placeholderTextColor="#94A3B8"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="newPassword"
                    accessibilityLabel="Confirm new password"
                    returnKeyType="done"
                    onSubmitEditing={handleSubmitNewPassword}
                    editable={!submitting}
                  />

                  {error ? (
                    <Text accessibilityRole="alert" style={styles.error}>
                      {error}
                    </Text>
                  ) : null}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: submitting }}
                    onPress={handleSubmitNewPassword}
                    disabled={submitting}
                    style={styles.button}
                  >
                    <LinearGradient
                      colors={['#00443E', '#006052', '#8CF000']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={styles.gradient}
                    >
                      <Text style={styles.buttonText}>
                        {submitting ? 'Resetting...' : 'Reset Password →'}
                      </Text>
                    </LinearGradient>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: resendSeconds > 0 || submitting,
                    }}
                    disabled={resendSeconds > 0 || submitting}
                    onPress={handleResend}
                    style={styles.resendButton}
                  >
                    <Text style={styles.link}>
                      {resendSeconds > 0
                        ? `Resend in 0:${String(resendSeconds).padStart(2, '0')}`
                        : 'Resend reset code'}
                    </Text>
                  </Pressable>
                </>
              )}
            </View>

            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={handleBack}
              style={styles.backButton}
            >
              <Text style={styles.backText}>
                {step === 'reset' ? '← Change email' : '← Back to sign in'}
              </Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F4FAF7',
  },
  safeArea: {
    flex: 1,
  },
  decorativeCircle: {
    position: 'absolute',
    top: -155,
    right: -165,
    width: 350,
    height: 350,
    borderRadius: 175,
    backgroundColor: '#00594F',
    borderWidth: 28,
    borderColor: '#9AFF00',
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 40,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingHorizontal: 24,
    paddingVertical: 34,
    shadowColor: '#00443E',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.1,
    shadowRadius: 20,
    elevation: 5,
  },
  iconCircle: {
    alignSelf: 'center',
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: '#E7F6F1',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 22,
  },
  icon: {
    fontSize: 34,
    color: '#006052',
  },
  title: {
    color: '#00443E',
    fontSize: 28,
    fontWeight: '700',
    textAlign: 'center',
  },
  subtitle: {
    color: '#6B817A',
    fontSize: 14,
    lineHeight: 22,
    textAlign: 'center',
    marginTop: 10,
  },
  divider: {
    height: 1,
    backgroundColor: '#D7E6DF',
    marginVertical: 28,
  },
  label: {
    color: '#19352F',
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 8,
  },
  fieldSpacing: {
    marginTop: 18,
  },
  input: {
    minHeight: 54,
    borderWidth: 1,
    borderColor: '#D7E6DF',
    borderRadius: 13,
    paddingHorizontal: 14,
    paddingVertical: 14,
    color: '#19352F',
    fontSize: 16,
  },
  codeInput: {
    fontSize: 22,
    letterSpacing: 6,
    textAlign: 'center',
  },
  inputError: {
    borderColor: '#FF684D',
  },
  error: {
    color: '#C53D28',
    fontSize: 13,
    marginTop: 10,
  },
  button: {
    marginTop: 26,
    borderRadius: 14,
    overflow: 'hidden',
  },
  gradient: {
    minHeight: 54,
    paddingHorizontal: 12,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  previewNote: {
    color: '#6B817A',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 18,
  },
  resendButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 16,
  },
  link: {
    fontSize: 14,
    fontWeight: '600',
    color: '#006052',
    textAlign: 'center',
  },
  backButton: {
    alignSelf: 'center',
    marginTop: 30,
    padding: 10,
  },
  backText: {
    color: '#006052',
    fontSize: 15,
    fontWeight: '600',
  },
});
