import { useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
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

export default function VerifyEmailScreen() {
  const params = useLocalSearchParams<{ email?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';

  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [expiresAt, setExpiresAt] = useState(
    () => Date.now() + 5 * 60 * 1000,
  );
  const [resendAt, setResendAt] = useState(
    () => Date.now() + 30 * 1000,
  );

  const otpRequested = useRef(false);

  useEffect(() => {
    if (otpRequested.current || !email) {
      return;
    }

    otpRequested.current = true;

    const apiUrl = process.env.EXPO_PUBLIC_API_URL;

    if (!apiUrl) {
      return;
    }

    fetch(`${apiUrl}/api/auth/otp/request`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email }),
    }).catch((requestError) => {
      console.error('Auto OTP request failed:', requestError);
    });
  }, [email]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const secondsRemaining = Math.max(
    0,
    Math.ceil((expiresAt - now) / 1000),
  );

  const resendSeconds = Math.max(
    0,
    Math.ceil((resendAt - now) / 1000),
  );

  const minutes = Math.floor(secondsRemaining / 60);
  const seconds = String(secondsRemaining % 60).padStart(2, '0');

  const [emailName, emailDomain] = email.split('@');
  const maskedEmail = emailDomain
    ? `${emailName.slice(0, 2)}••@${emailDomain}`
    : 'your corporate email';

  async function verifyCode() {
    if (submitting) {
      return;
    }

    if (code.length !== 6) {
      setError('Please enter all six digits.');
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
      const response = await fetch(`${apiUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, code }),
      });

      const data = (await response.json()) as {
        message?: string;
      };

      if (!response.ok) {
        setError(data.message || 'Verification failed.');
        return;
      }

      Alert.alert('Email verified', 'Your email has been verified.', [
        {
          text: 'Sign in',
          onPress: () => router.replace('/'),
        },
      ]);
    } catch (requestError) {
      console.error('OTP verify request failed:', requestError);

      setError(
        'Cannot connect to the backend. Check your Wi-Fi, API address and backend server.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function resendCode() {
    const currentTime = Date.now();

    if (currentTime < resendAt || submitting) {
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
      const response = await fetch(`${apiUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email }),
      });

      const data = (await response.json()) as {
        message?: string;
      };

      if (response.status === 429) {
        setError(data.message || 'Please wait before requesting a new code.');
        return;
      }

      const now = Date.now();
      setNow(now);
      setExpiresAt(now + 5 * 60 * 1000);
      setResendAt(now + 30 * 1000);
      setCode('');
    } catch (requestError) {
      console.error('OTP resend request failed:', requestError);

      setError(
        'Cannot connect to the backend. Check your Wi-Fi, API address and backend server.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  function changeEmail() {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/register');
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <View pointerEvents="none" style={styles.topCircle} />

      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          style={styles.safeArea}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.cardArea}>
              <View style={styles.card}>
                <View
                  style={[
                    styles.iconCircle,
                    Boolean(error) && styles.errorCircle,
                  ]}
                >
                  <Text style={styles.icon}>
                    {error ? '!' : '✉'}
                  </Text>
                </View>

                <Text style={styles.title}>
                  {error ? "Let's try that again" : 'Check your email'}
                </Text>

                <Text style={styles.subtitle}>
                  {error
                    ? 'Check your code and try again.'
                    : 'Enter the six-digit verification code for'}
                </Text>

                <Text style={styles.email}>{maskedEmail}</Text>

                <TextInput
                  style={[
                    styles.codeInput,
                    Boolean(error) && styles.invalidInput,
                  ]}
                  accessibilityLabel="Six-digit verification code"
                  placeholder="000000"
                  placeholderTextColor="#A4B7AE"
                  value={code}
                  onChangeText={(value) => {
                    setCode(value.replace(/\D/g, '').slice(0, 6));
                    setError('');
                  }}
                  keyboardType="number-pad"
                  textContentType="oneTimeCode"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoCorrect={false}
                  selectionColor="#006052"
                  editable={!submitting}
                />

                {error ? (
                  <Text
                    style={styles.errorText}
                    accessibilityRole="alert"
                    accessibilityLiveRegion="polite"
                  >
                    {error}
                  </Text>
                ) : null}

                <Text style={styles.subtitle}>Code expires in</Text>

                <View style={styles.timerBadge}>
                  <Text style={styles.timerText}>
                    {secondsRemaining > 0
                      ? `${minutes}:${seconds} remaining`
                      : 'Code expired'}
                  </Text>
                </View>

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: submitting }}
                  onPress={verifyCode}
                  disabled={submitting}
                  style={({ pressed }) => [
                    styles.button,
                    (pressed || submitting) && styles.pressed,
                  ]}
                >
                  <LinearGradient
                    colors={['#00443E', '#006052', '#8CF000']}
                    locations={[0, 0.65, 1]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.gradient}
                  >
                    <Text style={styles.buttonText}>
                      {submitting
                        ? 'Verifying...'
                        : error
                          ? 'Try Again →'
                          : 'Verify Email →'}
                    </Text>
                  </LinearGradient>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: resendSeconds > 0 || submitting,
                  }}
                  disabled={resendSeconds > 0 || submitting}
                  onPress={resendCode}
                  style={styles.resendButton}
                >
                  <Text style={styles.link}>
                    {resendSeconds > 0
                      ? `Resend in 0:${String(resendSeconds).padStart(2, '0')}`
                      : 'Resend verification code'}
                  </Text>
                </Pressable>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={changeEmail}
              disabled={submitting}
              style={styles.changeEmail}
            >
              <Text style={styles.link}>Change email address</Text>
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
    overflow: 'hidden',
  },
  safeArea: {
    flex: 1,
  },
  topCircle: {
    position: 'absolute',
    width: 360,
    height: 360,
    borderRadius: 180,
    borderWidth: 32,
    borderColor: '#9AFF00',
    backgroundColor: '#00594E',
    top: -140,
    right: -190,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 22,
    paddingVertical: 20,
  },
  cardArea: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 24,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingHorizontal: 24,
    paddingVertical: 32,
    shadowColor: '#00443E',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 5,
  },
  iconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: '#E7F5EF',
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  errorCircle: {
    backgroundColor: '#FFF0EB',
  },
  icon: {
    fontSize: 38,
    fontWeight: '700',
    color: '#006052',
  },
  title: {
    fontSize: 27,
    fontWeight: '700',
    color: '#00443E',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 21,
    color: '#6A8078',
    textAlign: 'center',
    marginTop: 12,
  },
  email: {
    fontSize: 15,
    fontWeight: '600',
    color: '#006052',
    textAlign: 'center',
    marginTop: 6,
  },
  codeInput: {
    height: 60,
    borderWidth: 1.5,
    borderColor: '#006052',
    borderRadius: 12,
    fontSize: 26,
    letterSpacing: 8,
    textAlign: 'center',
    color: '#00443E',
    paddingHorizontal: 12,
    marginTop: 30,
    marginBottom: 10,
  },
  invalidInput: {
    borderColor: '#FF684D',
  },
  errorText: {
    color: '#B83A27',
    backgroundColor: '#FFF0EB',
    borderRadius: 10,
    padding: 10,
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 8,
  },
  timerBadge: {
    alignSelf: 'center',
    backgroundColor: '#E7F5EF',
    borderRadius: 20,
    paddingHorizontal: 18,
    paddingVertical: 9,
    marginTop: 6,
  },
  timerText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#006052',
  },
  button: {
    marginTop: 24,
    borderRadius: 14,
    overflow: 'hidden',
  },
  gradient: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  buttonText: {
    fontSize: 18,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  pressed: {
    opacity: 0.8,
  },
  resendButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  link: {
    fontSize: 14,
    fontWeight: '600',
    color: '#006052',
    textAlign: 'center',
  },
  changeEmail: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
