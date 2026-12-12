import { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import CodeInput, { CODE_LENGTH, type CodeInputHandle } from '../components/auth/code-input';
import { apiRequest } from '../lib/api';
import { clearToken, getToken } from '../lib/auth-token';
import { colors, gradientColors, radii } from '../lib/theme';
import { formatCountdown, secondsParam, type OtpStatus } from '../lib/otp';

// Module 4: corporate email verification after sign-up (or after signing in
// to a not-yet-verified account). The code was already emailed by the
// register/login call; this screen shows the server's timers, verifies the
// code (auto-submitted on the 6th digit) and goes home on success.
const DEFAULT_EXPIRY_SECONDS = 600;
const DEFAULT_RESEND_SECONDS = 60;

export default function VerifyEmailScreen() {
  const params = useLocalSearchParams<{ email?: string; otpStatus?: OtpStatus; expiresIn?: string; resendIn?: string }>();
  const email = typeof params.email === 'string' ? params.email : '';
  const initialStatus: OtpStatus = params.otpStatus ?? 'cooldown';

  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(initialStatus === 'failed');
  // A dead code (expired / locked / replaced) needs a new one before typing.
  const [needsNewCode, setNeedsNewCode] = useState(initialStatus !== 'active');
  const [now, setNow] = useState(() => Date.now());
  const [expiresAt, setExpiresAt] = useState<number | null>(() =>
    initialStatus === 'active' ? Date.now() + secondsParam(params.expiresIn, DEFAULT_EXPIRY_SECONDS) * 1000 : null,
  );
  const [resendAt, setResendAt] = useState(() =>
    initialStatus === 'failed' ? 0 : Date.now() + secondsParam(params.resendIn, DEFAULT_RESEND_SECONDS) * 1000,
  );

  const inputRef = useRef<CodeInputHandle>(null);
  const autoRequested = useRef(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const sendCode = useCallback(async () => {
    if (!email) return;
    setSending(true);
    setError('');
    const result = await apiRequest<{ expiresInSeconds?: number; resendInSeconds?: number }>('/api/auth/otp/request', {
      method: 'POST',
      body: { email },
    });
    setSending(false);
    const at = Date.now();
    setNow(at);

    if (result.ok) {
      setSendFailed(false);
      setNeedsNewCode(false);
      setCode('');
      setExpiresAt(at + (result.data.expiresInSeconds ?? DEFAULT_EXPIRY_SECONDS) * 1000);
      setResendAt(at + (result.data.resendInSeconds ?? DEFAULT_RESEND_SECONDS) * 1000);
      inputRef.current?.focus();
      return;
    }
    if (result.code === 'otp_cooldown' || result.status === 429) {
      const retry = Number(result.details?.retryAfterSeconds);
      setResendAt(at + (Number.isFinite(retry) && retry > 0 ? retry : DEFAULT_RESEND_SECONDS) * 1000);
      setError(result.message);
      return;
    }
    if (result.code === 'email_send_failed') {
      setSendFailed(true);
      setResendAt(0);
      return;
    }
    setError(result.message);
  }, [email]);

  // Opened without a fresh code (cooldown when it was sent, or an older
  // link): ask once for a code as soon as the cooldown allows.
  useEffect(() => {
    if (autoRequested.current || initialStatus !== 'cooldown' || !email) return;
    const timer = setTimeout(() => {
      autoRequested.current = true;
      void sendCode();
    }, Math.max(0, resendAt - Date.now()));
    return () => clearTimeout(timer);
  }, [email, initialStatus, resendAt, sendCode]);

  async function verifyCode(candidate: string = code) {
    if (submitting) return;
    if (candidate.length !== CODE_LENGTH) {
      setError('Please enter all six digits.');
      return;
    }
    setError('');
    setSubmitting(true);
    const result = await apiRequest<{ message: string }>('/api/auth/otp/verify', {
      method: 'POST',
      body: { email, code: candidate },
    });
    setSubmitting(false);

    if (result.ok) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      inputRef.current?.blur();
      // Register (and login) already stored the session token, so verifying
      // finishes sign-up straight into the app. Without one, sign in first.
      router.replace((await getToken()) ? '/(tabs)/home' : '/');
      return;
    }

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setCode('');
    setError(result.message);
    if (result.code === 'expired' || result.code === 'too_many_attempts' || result.code === 'no_code') {
      setNeedsNewCode(true);
      setExpiresAt(null);
      inputRef.current?.blur();
    } else {
      inputRef.current?.focus();
    }
  }

  async function switchAccount() {
    await clearToken();
    router.replace('/register');
  }

  const expirySeconds = expiresAt === null ? 0 : Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const resendSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const codeExpired = expiresAt !== null && expirySeconds === 0;
  const inputLocked = submitting || sendFailed || needsNewCode || codeExpired;
  const canResend = resendSeconds === 0 && !sending && !submitting;
  const canVerify = !inputLocked && code.length === CODE_LENGTH;

  const [emailName, emailDomain] = email.split('@');
  const maskedEmail = emailDomain ? `${emailName.slice(0, 2)}••@${emailDomain}` : 'your work email';
  const showErrorIcon = sendFailed || Boolean(error);
  const title = sendFailed ? "Couldn't send code" : error ? "Let's try that again" : 'Check your email';

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <View pointerEvents="none" style={styles.topCircle} />

      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView style={styles.safeArea} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={styles.cardArea}>
              <View style={styles.card}>
                <View style={[styles.iconCircle, showErrorIcon && styles.errorCircle]}>
                  <Text style={[styles.icon, showErrorIcon && styles.iconError]}>{showErrorIcon ? '!' : '✉'}</Text>
                </View>

                <Text style={styles.title} accessibilityRole="header">
                  {title}
                </Text>
                <Text style={styles.subtitle}>
                  {sendFailed ? "We couldn't email your verification code to" : 'Enter the six-digit code we sent to'}
                </Text>
                <Text style={styles.email}>{maskedEmail}</Text>

                {sendFailed ? (
                  <View style={styles.failBox} accessibilityRole="alert" accessibilityLiveRegion="polite">
                    <Text style={styles.failText}>Your account is saved. Check your connection, then tap Resend.</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Resend verification code"
                      accessibilityState={{ disabled: !canResend }}
                      disabled={!canResend}
                      onPress={sendCode}
                      style={({ pressed }) => [styles.failButton, (pressed || !canResend) && styles.pressed]}
                    >
                      {sending ? <ActivityIndicator color={colors.card} /> : <Text style={styles.failButtonText}>Resend</Text>}
                    </Pressable>
                  </View>
                ) : (
                  <>
                    <CodeInput
                      ref={inputRef}
                      value={code}
                      onChange={(next) => {
                        setCode(next);
                        if (error) setError('');
                      }}
                      onComplete={(full) => void verifyCode(full)}
                      error={Boolean(error)}
                      disabled={inputLocked}
                      autoFocus={!inputLocked}
                    />

                    {error ? (
                      <Text style={styles.errorText} accessibilityRole="alert" accessibilityLiveRegion="polite">
                        {error}
                      </Text>
                    ) : null}

                    <View style={styles.timerBadge}>
                      <Text style={styles.timerText}>
                        {needsNewCode
                          ? sending || initialStatus === 'cooldown'
                            ? 'Sending your code…'
                            : 'Request a new code to continue'
                          : codeExpired
                            ? 'Code expired. Request a new one.'
                            : `Code expires in ${formatCountdown(expirySeconds)}`}
                      </Text>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !canVerify }}
                      onPress={() => void verifyCode()}
                      disabled={!canVerify}
                      style={({ pressed }) => [styles.button, (pressed || !canVerify) && styles.pressed]}
                    >
                      <LinearGradient
                        colors={gradientColors}
                        locations={[0, 0.65, 1]}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 0 }}
                        style={styles.gradient}
                      >
                        <Text style={styles.buttonText}>{submitting ? 'Verifying…' : 'Verify Email →'}</Text>
                      </LinearGradient>
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !canResend }}
                      disabled={!canResend}
                      onPress={sendCode}
                      style={styles.resendButton}
                    >
                      <Text style={[styles.link, !canResend && styles.linkDisabled]}>
                        {sending
                          ? 'Sending…'
                          : resendSeconds > 0
                            ? `Resend code in ${formatCountdown(resendSeconds)}`
                            : 'Resend verification code'}
                      </Text>
                    </Pressable>
                  </>
                )}
              </View>
            </View>

            <Pressable accessibilityRole="button" onPress={switchAccount} disabled={submitting} style={styles.changeEmail}>
              <Text style={styles.link}>Wrong email? Use a different one</Text>
            </Pressable>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, overflow: 'hidden' },
  safeArea: { flex: 1 },
  topCircle: {
    position: 'absolute',
    width: 360,
    height: 360,
    borderRadius: 180,
    borderWidth: 32,
    borderColor: colors.limeBorder,
    backgroundColor: colors.headerBackground,
    top: -140,
    right: -190,
  },
  content: { flexGrow: 1, paddingHorizontal: 22, paddingVertical: 20 },
  cardArea: { flexGrow: 1, justifyContent: 'center', paddingVertical: 24 },
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    paddingHorizontal: 24,
    paddingVertical: 32,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 5,
  },
  iconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: colors.lightGreen,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  errorCircle: { backgroundColor: '#FFF0EB' },
  icon: { fontSize: 38, fontWeight: '700', color: colors.primaryMid },
  iconError: { color: colors.errorAlt },
  title: { fontSize: 27, fontWeight: '700', color: colors.primaryDark, textAlign: 'center' },
  subtitle: { fontSize: 14, lineHeight: 21, color: colors.subtitle, textAlign: 'center', marginTop: 12 },
  email: { fontSize: 15, fontWeight: '600', color: colors.primaryMid, textAlign: 'center', marginTop: 6 },
  errorText: {
    color: colors.error,
    backgroundColor: '#FFF0EB',
    borderRadius: radii.sm,
    padding: 10,
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 8,
  },
  failBox: { marginTop: 24, backgroundColor: '#FFF0EB', borderRadius: radii.md, padding: 16, alignItems: 'center', gap: 12 },
  failText: { color: colors.error, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  failButton: {
    minHeight: 46,
    minWidth: 160,
    borderRadius: radii.md,
    backgroundColor: colors.primaryMid,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  failButtonText: { color: colors.card, fontSize: 16, fontWeight: '700' },
  timerBadge: {
    alignSelf: 'center',
    backgroundColor: colors.lightGreen,
    borderRadius: radii.lg,
    paddingHorizontal: 18,
    paddingVertical: 9,
    marginTop: 6,
  },
  timerText: { fontSize: 13, fontWeight: '600', color: colors.primaryMid },
  button: { marginTop: 24, borderRadius: radii.md, overflow: 'hidden' },
  gradient: { minHeight: 54, alignItems: 'center', justifyContent: 'center', padding: 12 },
  buttonText: { fontSize: 18, fontWeight: '700', color: colors.card },
  pressed: { opacity: 0.6 },
  resendButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  link: { fontSize: 14, fontWeight: '600', color: colors.primaryMid, textAlign: 'center' },
  linkDisabled: { color: colors.label },
  changeEmail: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
