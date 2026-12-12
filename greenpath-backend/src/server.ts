import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import 'dotenv/config';

import { pool } from './db/client.js';
import { signToken } from './auth/jwt.js';
import { requireAuth } from './middleware/require-auth.js';
import { requireRole } from './middleware/require-role.js';
import { requireVerified, isCorporateEmail, corporateDomains } from './middleware/require-verified.js';
import { requestOtp, verifyOtp, ensureActiveOtp, otpDevHookEnabled, devLastOtp, type EnsureResult, type RequestResult } from './otp/otp.js';
import { OTP_RESEND_COOLDOWN_SECONDS, OTP_TTL_SECONDS } from './otp/otp-rules.js';
import { warmUpMailer } from './email/mailer.js';
import { requestPasswordReset, resetPassword } from './password-reset/password-reset.js';
import { computeRoute } from './routing/route-service.js';
import type { RouteWeight } from './routing/dijkstra.js';
import { registerVehicle, listVehiclesForDriver, updateVehicleEmissionProfile } from './fleet/vehicles-service.js';
import { isDeclaredClass, isFuelType, DECLARED_CLASSES, FUEL_TYPES } from './carbon/emissions.js';
import {
  companyCarbonSummary,
  currentReportYear,
  listFactors,
  localDateRange,
  recalculateCarbon,
  recentMonthsRange,
  recordMissingTripCarbon,
  userCarbonSummary,
} from './carbon/carbon-service.js';
import { buildGriReport, griCsv, griPdf } from './carbon/gri-report.js';
import {
  createTrip,
  searchTrips,
  matchTrips,
  reoptimizeStops,
  rideTypeOf,
  listUpcomingShuttles,
  SHUTTLE_MIN_SEATS,
  type RideType,
  type WomenOnlyVisibility,
} from './trips/trips-service.js';
import {
  bookTrip,
  cancelBooking,
  listBookingsForRider,
  getTripSeats,
  MAX_SEATS_PER_BOOKING,
} from './trips/booking-service.js';
import { firstFitDecreasing, bestFitDecreasing } from './trips/group-packing.js';
import { createServer } from 'node:http';
import { attachRealtime, realtimeStats, startTracking } from './realtime/ws-server.js';
import { broadcastToTrip } from './realtime/hub.js';
import {
  startTrip,
  completeTrip,
  getLiveTrip,
  listDriverTrips,
  listTripPassengers,
  getDriverWeekSummary,
} from './trips/trip-lifecycle.js';
import { getTripAccess, isUuid } from './safety/trip-access.js';
import { raiseAlert, listAlerts, updateAlertStatus, markSafe, activeSosFor } from './safety/alerts-service.js';
import {
  getSafetyPreferences,
  updateSafetyPreferences,
  requestWomenOnly,
  decideWomenOnly,
  isWomenOnlyApproved,
} from './safety/safety-preferences.js';
import { notifyTripShare } from './safety/trip-sharing.js';
import { runMonitorSweep, lastSweep } from './safety/trip-monitor-service.js';
import { purgeOldLocations, retentionDaysFromEnv, getTripTrack } from './safety/location-data.js';
import { afterTripCompleted } from './trips/trip-finish.js';
import { log } from './lib/logger.js';
import {
  activityMiddleware,
  recordActivity,
  listActivity,
  activityActions,
  activityStats,
  purgeOldActivity,
  activityRetentionDays,
  type StatsRange,
} from './admin/activity-log.js';
import {
  listTables,
  listRows,
  getRow,
  updateRow,
  insertRow,
  deleteRow,
  exportRows,
  BrowserError,
  TABLES,
  type Filter,
} from './admin/db-browser.js';
import { databaseHealth, cancelQuery, maintainTable, takeSizeSnapshot } from './admin/db-health.js';
import { installQueryStats, resetQueryStats } from './db/query-stats.js';

// Time every SQL query for the admin "Database health" page.
installQueryStats();
import {
  CURRENCY,
  TOPUP_MIN_CENTS,
  TOPUP_MAX_CENTS,
  TOPUP_DAILY_MAX_CENTS,
  getBalanceCents,
  listLedger,
  topUp,
  employerCredit,
  buildTripFare,
  settleTripFares,
  settleUnsettledTrips,
  upcomingFares,
  walletSummary,
  recentTransactions,
  ratePerKmCents,
} from './wallet/wallet-service.js';
import {
  getOverview,
  listTrips,
  getTrip,
  cancelTrip,
  listLiveTrips,
  listVehicles,
  setVehicleActive,
  listEmployees,
  setEmployeeRole,
  createShuttleTrips,
} from './admin/admin-service.js';
import {
  listContacts,
  addContact,
  deleteContact,
  MAX_CONTACTS_PER_USER,
} from './safety/emergency-contacts.js';
import { forwardGeocode, reverseGeocode } from './geocode/geocode-service.js';

const app = express();
const port = Number(process.env.PORT) || 4000;

// Behind Nginx (see deploy/), set TRUST_PROXY=1 so rate limits and logs
// use the real client IP from X-Forwarded-For instead of the proxy's.
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
}
const bootedAt = Date.now();

// --- Security middleware ---

// Sets a range of secure HTTP response headers (hides X-Powered-By, blocks
// MIME sniffing, etc.). Safe defaults for a JSON API.
app.use(helmet());

// CORS: a native mobile app doesn't send an Origin header, so these rules
// don't affect the Expo app. They matter if the API is ever called from a
// browser — only listed origins are allowed. Set CORS_ORIGINS in .env as a
// comma-separated list (e.g. https://app.greenpath.com). If it's unset, all
// origins are allowed, which is fine for local development.
const allowedOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : true,
  }),
);

// Reject oversized JSON bodies instead of parsing them — a basic guard
// against a client sending a huge payload to exhaust memory. The admin
// Database browser gets 1 MB, enough to edit a trip's route polyline.
const smallJson = express.json({ limit: '10kb' });
const adminDbJson = express.json({ limit: '1mb' });
app.use((request, response, next) =>
  request.path.startsWith('/api/admin/db/') ? adminDbJson(request, response, next) : smallJson(request, response, next),
);

// --- Rate limiting ---

// General ceiling across the whole API, per IP. Generous enough that normal
// app use never hits it, but it caps runaway or abusive traffic.
const generalLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: Number(process.env.RATE_LIMIT_MAX) || 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: 'Too many requests. Please slow down and try again shortly.',
  },
});

app.use(generalLimiter);

// Activity log: records every API request that changes data (see
// admin/activity-log.ts). Bodies and passwords are never stored.
app.use(activityMiddleware);

// Stricter limit on the credential endpoints (login, register, OTP, password
// reset), per IP, to blunt brute-force and code-guessing. The 5-attempt cap
// inside the OTP/reset logic guards a single code; this guards the endpoints
// as a whole, including attempts to request many codes.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.AUTH_RATE_LIMIT_MAX) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    message: 'Too many attempts. Please wait a few minutes and try again.',
  },
});

type UserRow = {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  phone: string;
  company: string;
  email_verified: boolean;
  role: string;
  preferred_mode: 'passenger' | 'driver' | null;
  preferred_ride_type: 'carpool' | 'shuttle' | null;
  created_at: Date;
};

// Compared against when the email is unknown, so login takes about the
// same time whether or not the account exists (prevents attackers
// discovering valid emails from response timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

// Shapes a database row into the object we send back to the app.
function toPublicUser(user: UserRow) {
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    phone: user.phone,
    company: user.company,
    emailVerified: user.email_verified,
    role: user.role,
    preferredMode: user.preferred_mode,
    preferredRideType: user.preferred_ride_type,
    createdAt: user.created_at,
  };
}

// Health check for uptime monitors / the process manager. Public, and
// reports counts only (no user or trip data).
app.get('/api/health', async (_request, response) => {
  let db: 'ok' | 'down' = 'ok';
  try {
    await pool.query('SELECT 1');
  } catch {
    db = 'down';
  }
  response.status(db === 'ok' ? 200 : 503).json({
    status: db === 'ok' ? 'ok' : 'degraded',
    message: 'ECO COMMUTE backend is running',
    uptimeSeconds: Math.round((Date.now() - bootedAt) / 1000),
    db,
    realtime: realtimeStats(),
    safetyMonitor: lastSweep ? { lastSweepAt: lastSweep.at, ...lastSweep.summary } : null,
  });
});

// The Module 1 "route-cost oracle": given an origin and destination, snaps
// each to the nearest known road junction and returns the shortest (or
// fastest) path between them. Public — no auth required — since route
// cost is not sensitive data on its own, and other modules will call the
// same computeRoute() function directly in-process rather than over HTTP.
function isValidPoint(value: unknown): value is { lat: number; lng: number } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const point = value as Record<string, unknown>;
  return (
    typeof point.lat === 'number' &&
    typeof point.lng === 'number' &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180
  );
}

app.post('/api/route', async (request, response) => {
  try {
    const { origin, destination, weight } = request.body ?? {};

    if (!isValidPoint(origin) || !isValidPoint(destination)) {
      return response.status(400).json({
        message:
          'origin and destination are required, each as { lat, lng } numbers.',
      });
    }

    const routeWeight: RouteWeight = weight === 'distance' ? 'distance' : 'time';

    const result = await computeRoute(origin, destination, routeWeight);

    if (!result.found) {
      return response.status(200).json({
        found: false,
        message: 'No route could be found between those points.',
      });
    }

    return response.status(200).json({
      found: true,
      weight: routeWeight,
      source: result.source,
      distanceMeters: Math.round(result.distanceMeters),
      timeSeconds: Math.round(result.timeSeconds),
      nodesExpanded: result.nodesExpanded,
      path: result.path,
    });
  } catch (error) {
    console.error('Route error:', error);

    return response.status(500).json({
      message: 'Unable to compute a route.',
    });
  }
});

// --- Geocoding ---

app.get('/api/geocode', async (request, response) => {
  try {
    const q = request.query.q;

    if (typeof q !== 'string' || q.trim().length < 2) {
      return response.status(400).json({
        message: 'q is required and must be at least 2 characters.',
      });
    }

    const results = await forwardGeocode(q);

    return response.status(200).json({ results });
  } catch (error) {
    console.error('Forward geocode error:', error);
    return response.status(500).json({ message: 'Unable to geocode that query.' });
  }
});

app.get('/api/reverse-geocode', async (request, response) => {
  try {
    const latStr = request.query.lat;
    const lngStr = request.query.lng;

    if (typeof latStr !== 'string' || typeof lngStr !== 'string') {
      return response.status(400).json({
        message: 'lat and lng query parameters are required.',
      });
    }

    const lat = Number(latStr);
    const lng = Number(lngStr);

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return response.status(400).json({
        message: 'lat and lng must be valid coordinate numbers.',
      });
    }

    const results = await reverseGeocode(lat, lng);

    return response.status(200).json({ results });
  } catch (error) {
    console.error('Reverse geocode error:', error);
    return response.status(500).json({ message: 'Unable to reverse-geocode that location.' });
  }
});

// Module 4: what the app needs to show after a code was (or wasn't) sent —
// the expiry and resend countdowns, or a "Couldn't send code – Resend" state.
const EMAIL_SEND_FAILED_MESSAGE = "We couldn't send the verification code. Tap Resend to try again.";

// `sent` = an email went out just now. `sent: false` with timers means the
// previous code is still valid (login reuses it); only `code` signals trouble.
type OtpBlock =
  | { sent: boolean; expiresInSeconds: number; resendInSeconds: number }
  | { sent: false; code: 'email_send_failed'; message: string }
  | { sent: false; code: 'otp_cooldown'; resendInSeconds: number };

function toOtpBlock(result: RequestResult | EnsureResult): OtpBlock {
  if (result.ok) {
    if ('expiresInSeconds' in result) {
      return { sent: result.sent, expiresInSeconds: result.expiresInSeconds, resendInSeconds: result.resendInSeconds };
    }
    // no_account cannot happen right after register/login; report the normal timers.
    return { sent: true, expiresInSeconds: OTP_TTL_SECONDS, resendInSeconds: OTP_RESEND_COOLDOWN_SECONDS };
  }
  if (result.reason === 'cooldown') {
    return { sent: false, code: 'otp_cooldown', resendInSeconds: result.retryAfterSeconds };
  }
  return { sent: false, code: 'email_send_failed', message: EMAIL_SEND_FAILED_MESSAGE };
}

app.post('/api/auth/register', authLimiter, async (request, response) => {
  try {
    const { fullName, email, password, role } = request.body ?? {};

    if (
      typeof fullName !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string'
    ) {
      return response.status(400).json({
        message: 'Full name, email and password are required.',
      });
    }

    // Defaults to 'rider' — most employees book rides, not drive them.
    // 'admin' is intentionally never accepted here; it's granted directly
    // in the database, not self-selected at signup.
    const cleanedRole = role === 'driver' ? 'driver' : 'rider';

    const cleanedName = fullName.trim();
    const cleanedEmail = email.trim().toLowerCase();

    if (cleanedName.length < 2) {
      return response.status(400).json({
        message: 'Please enter a valid full name.',
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanedEmail)) {
      return response.status(400).json({
        message: 'Please enter a valid email address.',
      });
    }

    // Module 4: only company email addresses, when an allowlist is set.
    if (!isCorporateEmail(cleanedEmail)) {
      return response.status(400).json({
        message: `Please sign up with your work email (${corporateDomains().map((d) => '@' + d).join(', ')}).`,
        code: 'email_domain',
      });
    }

    if (password.length < 8) {
      return response.status(400).json({
        message: 'Password must contain at least 8 characters.',
      });
    }

    if (Buffer.byteLength(password, 'utf8') > 72) {
      return response.status(400).json({
        message: 'Password is too long.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const id = randomUUID();

    try {
      const result = await pool.query<UserRow>(
        `INSERT INTO users (id, full_name, email, password_hash, role)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [id, cleanedName, cleanedEmail, passwordHash, cleanedRole],
      );

      // Module 4: email the verification code right away. The account is
      // kept whatever happens to the email; a failed or timed-out send
      // (10 s cap) comes back as otp.code = 'email_send_failed' so the app
      // can offer Resend. The token lets the app finish sign-up straight
      // into the home screen once the code is confirmed.
      const otp = toOtpBlock(await requestOtp(cleanedEmail));

      return response.status(201).json({
        message: 'Account created successfully.',
        token: signToken(result.rows[0].id),
        user: toPublicUser(result.rows[0]),
        otp,
      });
    } catch (dbError) {
      // 23505 = unique_violation. The UNIQUE constraint on email is the
      // real guard against duplicates, even under two simultaneous
      // registrations, so we rely on it rather than a prior SELECT.
      if ((dbError as { code?: string }).code === '23505') {
        return response.status(409).json({
          message: 'An account with this email already exists.',
        });
      }
      throw dbError;
    }
  } catch (error) {
    console.error('Registration error:', error);

    return response.status(500).json({
      message: 'Unable to create the account.',
    });
  }
});

app.post('/api/auth/login', authLimiter, async (request, response) => {
  try {
    const { email, password } = request.body ?? {};

    if (typeof email !== 'string' || typeof password !== 'string') {
      return response.status(400).json({
        message: 'Email and password are required.',
      });
    }

    const cleanedEmail = email.trim().toLowerCase();

    const result = await pool.query<UserRow>(
      'SELECT * FROM users WHERE email = $1',
      [cleanedEmail],
    );

    const user = result.rows[0];

    // Always run bcrypt.compare, even for unknown emails (see DUMMY_HASH).
    const passwordMatches = await bcrypt.compare(
      password,
      user?.password_hash ?? DUMMY_HASH,
    );

    // One generic message for both cases, so attackers cannot tell
    // which emails have accounts.
    if (!user || !passwordMatches) {
      return response.status(401).json({
        message: 'Invalid email or password.',
      });
    }

    const token = signToken(user.id);

    // Module 4: an unverified account is sent to the verify screen, never
    // home. Keep a still-valid code, or email a fresh one if it expired or
    // was locked by wrong guesses (10 s cap; failure -> email_send_failed).
    if (!user.email_verified) {
      const otp = toOtpBlock(await ensureActiveOtp(user.email));
      return response.status(200).json({
        message: 'Signed in. Verify your email to continue.',
        token,
        user: toPublicUser(user),
        verificationRequired: true,
        otp,
      });
    }

    return response.status(200).json({
      message: 'Signed in successfully.',
      token,
      user: toPublicUser(user),
    });
  } catch (error) {
    console.error('Login error:', error);

    return response.status(500).json({
      message: 'Unable to sign in.',
    });
  }
});

app.post('/api/auth/otp/request', authLimiter, async (request, response) => {
  try {
    const { email } = request.body ?? {};

    if (typeof email !== 'string') {
      return response.status(400).json({
        message: 'Email is required.',
      });
    }

    const cleanedEmail = email.trim().toLowerCase();
    const result = await requestOtp(cleanedEmail);

    if (!result.ok && result.reason === 'cooldown') {
      return response.status(429).json({
        message: `Please wait ${result.retryAfterSeconds} seconds before requesting a new code.`,
        code: 'otp_cooldown',
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    // Only reachable for a registered email (unknown ones never send), and
    // only while SMTP is failing; the user must hear that no code is coming.
    if (!result.ok) {
      return response.status(502).json({
        message: EMAIL_SEND_FAILED_MESSAGE,
        code: 'email_send_failed',
      });
    }

    // Same message and timers whether or not the email is registered, so
    // this can't be used to discover which accounts exist.
    return response.status(200).json({
      message: 'If that email is registered, a verification code has been sent.',
      expiresInSeconds: OTP_TTL_SECONDS,
      resendInSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    });
  } catch (error) {
    console.error('OTP request error:', error);

    return response.status(500).json({
      message: 'Unable to send a verification code.',
    });
  }
});

app.post('/api/auth/otp/verify', authLimiter, async (request, response) => {
  try {
    const { email, code } = request.body ?? {};

    if (typeof email !== 'string' || typeof code !== 'string') {
      return response.status(400).json({
        message: 'Email and code are required.',
      });
    }

    const cleanedEmail = email.trim().toLowerCase();
    const result = await verifyOtp(cleanedEmail, code.trim());

    if (result.ok) {
      return response.status(200).json({
        message: 'Email verified successfully.',
      });
    }

    const messages: Record<typeof result.reason, string> = {
      no_code: 'No active code for this email. Please request a new one.',
      expired: 'This code has expired. Please request a new one.',
      too_many_attempts:
        'Too many incorrect attempts. Please request a new code.',
      wrong_code: 'Invalid code. Please try again.',
    };

    const message =
      result.reason === 'wrong_code' && result.attemptsRemaining !== undefined
        ? `Invalid code. ${result.attemptsRemaining} ${result.attemptsRemaining === 1 ? 'attempt' : 'attempts'} left.`
        : messages[result.reason];

    return response.status(400).json({
      message,
      code: result.reason,
      ...(result.attemptsRemaining !== undefined ? { attemptsRemaining: result.attemptsRemaining } : {}),
    });
  } catch (error) {
    console.error('OTP verify error:', error);

    return response.status(500).json({
      message: 'Unable to verify the code.',
    });
  }
});

// Dev-only: the last code sent to an email, for automated smoke tests (the
// database only stores a hash). Registered ONLY when NODE_ENV !== 'production'
// AND OTP_DEV_HOOK=1; otherwise the route does not exist at all (404).
if (otpDevHookEnabled()) {
  console.warn('[DEV] OTP_DEV_HOOK=1: GET /api/dev/last-otp is enabled. Never set this outside local testing.');
  app.get('/api/dev/last-otp', (request, response) => {
    const email = typeof request.query.email === 'string' ? request.query.email.trim().toLowerCase() : '';
    const code = email ? devLastOtp(email) : undefined;
    if (!code) return response.status(404).json({ message: 'No code recorded for that email.' });
    return response.json({ email, code });
  });
}

app.post('/api/auth/password/request-reset', authLimiter, async (request, response) => {
  try {
    const { email } = request.body ?? {};

    if (typeof email !== 'string') {
      return response.status(400).json({
        message: 'Email is required.',
      });
    }

    const cleanedEmail = email.trim().toLowerCase();
    const result = await requestPasswordReset(cleanedEmail);

    if (!result.ok) {
      return response.status(429).json({
        message: `Please wait ${result.retryAfterSeconds} seconds before requesting a new code.`,
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    // Same message whether or not the email is registered, so this
    // can't be used to discover which accounts exist.
    return response.status(200).json({
      message: 'If that email is registered, a reset code has been sent.',
    });
  } catch (error) {
    console.error('Password reset request error:', error);

    return response.status(500).json({
      message: 'Unable to send a reset code.',
    });
  }
});

app.post('/api/auth/password/reset', authLimiter, async (request, response) => {
  try {
    const { email, code, newPassword } = request.body ?? {};

    if (
      typeof email !== 'string' ||
      typeof code !== 'string' ||
      typeof newPassword !== 'string'
    ) {
      return response.status(400).json({
        message: 'Email, code and new password are required.',
      });
    }

    const cleanedEmail = email.trim().toLowerCase();
    const result = await resetPassword(cleanedEmail, code.trim(), newPassword);

    if (result.ok) {
      return response.status(200).json({
        message: 'Password reset successfully. You can now sign in.',
      });
    }

    const messages: Record<typeof result.reason, string> = {
      no_code: 'No active reset code for this email. Please request a new one.',
      expired: 'This code has expired. Please request a new one.',
      too_many_attempts:
        'Too many incorrect attempts. Please request a new code.',
      wrong_code: 'Invalid code. Please try again.',
      weak_password: 'Password must be between 8 and 72 characters.',
    };

    return response.status(400).json({
      message: messages[result.reason],
    });
  } catch (error) {
    console.error('Password reset error:', error);

    return response.status(500).json({
      message: 'Unable to reset the password.',
    });
  }
});

// Protected route. requireAuth runs first; it only reaches this handler
// if a valid token was supplied, and res.locals.userId is the id from
// that token — read from the verified token, never from the request body.
app.get('/api/auth/me', requireAuth, async (_request, response) => {
  try {
    const userId = response.locals.userId as string;

    const result = await pool.query<UserRow>(
      'SELECT * FROM users WHERE id = $1',
      [userId],
    );

    const user = result.rows[0];

    if (!user) {
      return response.status(404).json({
        message: 'Account not found.',
      });
    }

    return response.status(200).json({
      user: toPublicUser(user),
    });
  } catch (error) {
    console.error('Profile error:', error);

    return response.status(500).json({
      message: 'Unable to load your profile.',
    });
  }
});

// Update the signed-in user's editable fields. Protected by requireAuth,
// so it only ever changes the account that owns the token — the id comes
// from the verified token (res.locals.userId), never from the body, so a
// user can't edit someone else's profile by passing a different id.
// Email and password are deliberately NOT editable here: email changes
// need re-verification and passwords go through the reset flow.
app.patch('/api/auth/me', requireAuth, async (request, response) => {
  try {
    const userId = response.locals.userId as string;
    const { fullName, phone, company } = request.body ?? {};

    if (
      typeof fullName !== 'string' ||
      typeof phone !== 'string' ||
      typeof company !== 'string'
    ) {
      return response.status(400).json({
        message: 'Full name, phone and company are required.',
      });
    }

    const cleanedName = fullName.trim();
    const cleanedPhone = phone.trim();
    const cleanedCompany = company.trim();

    if (cleanedName.length < 2) {
      return response.status(400).json({
        message: 'Please enter a valid full name.',
      });
    }

    if (cleanedName.length > 100) {
      return response.status(400).json({
        message: 'Full name is too long.',
      });
    }

    if (cleanedPhone.length > 25) {
      return response.status(400).json({
        message: 'Phone number is too long.',
      });
    }

    if (cleanedCompany.length > 100) {
      return response.status(400).json({
        message: 'Company name is too long.',
      });
    }

    const result = await pool.query<UserRow>(
      `UPDATE users
       SET full_name = $1, phone = $2, company = $3
       WHERE id = $4
       RETURNING *`,
      [cleanedName, cleanedPhone, cleanedCompany, userId],
    );

    const user = result.rows[0];

    if (!user) {
      return response.status(404).json({
        message: 'Account not found.',
      });
    }

    return response.status(200).json({
      message: 'Profile updated.',
      user: toPublicUser(user),
    });
  } catch (error) {
    console.error('Profile update error:', error);

    return response.status(500).json({
      message: 'Unable to update your profile.',
    });
  }
});

// Sets the Home screen's default view. Chosen on the first-launch "How
// are you travelling?" sheet, and updated whenever the user flips the
// Passenger / Driver switch. It changes nothing about what they're
// ALLOWED to do — every employee can both book and offer seats.
app.patch('/api/auth/me/mode', requireAuth, async (request, response) => {
  try {
    const { mode } = request.body ?? {};
    if (mode !== 'passenger' && mode !== 'driver') {
      return response.status(400).json({ message: "mode must be 'passenger' or 'driver'." });
    }
    const result = await pool.query<UserRow>(
      'UPDATE users SET preferred_mode = $1 WHERE id = $2 RETURNING *',
      [mode, response.locals.userId as string],
    );
    if (!result.rows[0]) {
      return response.status(404).json({ message: 'Account not found.' });
    }
    return response.status(200).json({ user: toPublicUser(result.rows[0]) });
  } catch (error) {
    console.error('Set mode error:', error);
    return response.status(500).json({ message: 'Unable to save your travel mode.' });
  }
});

// Passenger's default ride type (the "Carpool or Shuttle?" sheet, and the
// Carpool | Shuttle switch on Find a Ride). Only a default for search
// filtering — passengers can still book either kind.
app.patch('/api/auth/me/ride-type', requireAuth, async (request, response) => {
  try {
    const { rideType } = request.body ?? {};
    if (rideType !== 'carpool' && rideType !== 'shuttle') {
      return response.status(400).json({ message: "rideType must be 'carpool' or 'shuttle'." });
    }
    const result = await pool.query<UserRow>(
      'UPDATE users SET preferred_ride_type = $1 WHERE id = $2 RETURNING *',
      [rideType, response.locals.userId as string],
    );
    if (!result.rows[0]) {
      return response.status(404).json({ message: 'Account not found.' });
    }
    return response.status(200).json({ user: toPublicUser(result.rows[0]) });
  } catch (error) {
    console.error('Set ride type error:', error);
    return response.status(500).json({ message: 'Unable to save your ride type.' });
  }
});

// --- Module 2 Step 2: fleet + trips ---

// Registers a shuttle under the authenticated driver. Only 'driver'
// accounts may do this — requireRole looks the caller's role up fresh
// from the database (see middleware/require-role.ts), so a rider account
// gets a 403 here even with a valid token.
app.post('/api/vehicles', requireAuth, requireVerified, async (request, response) => {
  try {
    const { plate, model, capacity, fuelType, vehicleClass } = request.body ?? {};

    if (typeof plate !== 'string' || plate.trim().length === 0) {
      return response.status(400).json({ message: 'A plate number is required.' });
    }

    if (plate.trim().length > 20) {
      return response.status(400).json({ message: 'Plate number is too long.' });
    }

    // Seats offered to colleagues (driver not counted). 1-60 covers a car
    // through a full-size bus.
    if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity <= 0 || capacity > 60) {
      return response.status(400).json({
        message: 'capacity is required and must be a whole number from 1 to 60.',
      });
    }

    if (model !== undefined && (typeof model !== 'string' || model.trim().length > 60)) {
      return response.status(400).json({ message: 'model must be text under 60 characters.' });
    }

    // Module 3 carbon (optional): what it burns and its size.
    if (fuelType !== undefined && !isFuelType(fuelType)) {
      return response.status(400).json({ message: `fuelType must be one of: ${FUEL_TYPES.join(', ')}.` });
    }
    if (vehicleClass !== undefined && !isDeclaredClass(vehicleClass)) {
      return response.status(400).json({ message: `vehicleClass must be one of: ${DECLARED_CLASSES.join(', ')}.` });
    }

    const vehicle = await registerVehicle(response.locals.userId as string, {
      plate: plate.trim(),
      model: typeof model === 'string' ? model.trim() : undefined,
      capacity,
      fuelType,
      vehicleClass,
    });

    return response.status(201).json({ message: 'Vehicle registered.', vehicle });
  } catch (error) {
    console.error('Vehicle registration error:', error);
    return response.status(500).json({ message: 'Unable to register the vehicle.' });
  }
});

// The owner sets / corrects a vehicle's fuel and size (Module 3 carbon).
app.patch('/api/vehicles/:id', requireAuth, async (request, response) => {
  try {
    const vehicleId = request.params.id as string;
    if (!isUuid(vehicleId)) return response.status(404).json({ message: 'That vehicle does not exist.' });
    const { fuelType, vehicleClass } = request.body ?? {};
    if (fuelType === undefined && vehicleClass === undefined) {
      return response.status(400).json({ message: 'Send fuelType and/or vehicleClass.' });
    }
    if (fuelType !== undefined && !isFuelType(fuelType)) {
      return response.status(400).json({ message: `fuelType must be one of: ${FUEL_TYPES.join(', ')}.` });
    }
    if (vehicleClass !== undefined && !isDeclaredClass(vehicleClass)) {
      return response.status(400).json({ message: `vehicleClass must be one of: ${DECLARED_CLASSES.join(', ')}.` });
    }
    const result = await updateVehicleEmissionProfile(vehicleId, response.locals.userId as string, { fuelType, vehicleClass });
    if (!result.ok) {
      return result.reason === 'not_found'
        ? response.status(404).json({ message: 'That vehicle does not exist.' })
        : response.status(403).json({ message: 'That is not your vehicle.' });
    }
    return response.status(200).json({ message: 'Vehicle updated.', vehicle: result.vehicle });
  } catch (error) {
    console.error('Vehicle update error:', error);
    return response.status(500).json({ message: 'Unable to update the vehicle.' });
  }
});

// Lists the authenticated driver's own vehicles — used by the app to
// populate a "which vehicle is this trip?" picker when creating a trip.
app.get('/api/vehicles/mine', requireAuth, async (_request, response) => {
  try {
    const vehicles = await listVehiclesForDriver(response.locals.userId as string);
    return response.status(200).json({ vehicles });
  } catch (error) {
    console.error('List vehicles error:', error);
    return response.status(500).json({ message: 'Unable to load vehicles.' });
  }
});

// Creates a scheduled trip against one of the driver's own active
// vehicles. origin/destination are plain { lat, lng } points, same shape
// as /api/route — this endpoint doesn't call computeRoute() yet (that's
// Step 5, once matching/ordering are wired in); it just records where the
// trip starts and ends.
app.post('/api/trips', requireAuth, requireVerified, async (request, response) => {
  try {
    const { vehicleId, origin, destination, departureTime, womenOnly } = request.body ?? {};

    if (typeof vehicleId !== 'string' || vehicleId.trim().length === 0) {
      return response.status(400).json({ message: 'vehicleId is required.' });
    }

    if (!isValidPoint(origin) || !isValidPoint(destination)) {
      return response.status(400).json({
        message: 'origin and destination are required, each as { lat, lng } numbers.',
      });
    }

    if (typeof departureTime !== 'string') {
      return response.status(400).json({
        message: 'departureTime is required as an ISO 8601 date string.',
      });
    }

    const parsedDepartureTime = new Date(departureTime);
    if (Number.isNaN(parsedDepartureTime.getTime())) {
      return response.status(400).json({ message: 'departureTime is not a valid date.' });
    }

    if (womenOnly !== undefined && typeof womenOnly !== 'boolean') {
      return response.status(400).json({ message: 'womenOnly must be a boolean if provided.' });
    }

    // Module 4: only a driver with admin-approved women-only access can
    // publish a women-only trip.
    if (womenOnly === true && !(await isWomenOnlyApproved(response.locals.userId as string))) {
      return response.status(403).json({
        message: 'Women-only rides need approval. Request it in Safety settings.',
        code: 'women_only_not_approved',
      });
    }

    const result = await createTrip(response.locals.userId as string, {
      vehicleId,
      origin,
      destination,
      departureTime: parsedDepartureTime,
      womenOnly,
    });

    if (!result.ok) {
      const messages: Record<typeof result.reason, string> = {
        vehicle_not_found: 'That vehicle does not exist.',
        not_your_vehicle: 'You can only create trips for your own vehicles.',
        vehicle_inactive: 'That vehicle is not active.',
        departure_in_past: 'departureTime must be in the future.',
        shuttle_admin_only:
          'Shuttle trips (vehicles with 8 or more seats) are scheduled by the admin team in the dashboard.',
      };

      const statusCode =
        result.reason === 'not_your_vehicle' || result.reason === 'shuttle_admin_only' ? 403 : 400;
      return response.status(statusCode).json({ message: messages[result.reason] });
    }

    return response.status(201).json({ message: 'Trip created.', trip: result.trip });
  } catch (error) {
    console.error('Trip creation error:', error);
    return response.status(500).json({ message: 'Unable to create the trip.' });
  }
});

// Searches for upcoming, bookable trips near a rider's requested origin
// and destination. Open to any authenticated role (a driver account can
// search too, e.g. to see what else is running). Query params, since this
// is a GET: originLat/originLng/destinationLat/destinationLng (required
// numbers), radiusMeters (optional, metres), departureAfter/
// departureBefore (optional ISO date strings).
app.get('/api/trips/search', requireAuth, async (request, response) => {
  try {
    const query = request.query;

    function parseCoordinate(value: unknown): number | null {
      if (typeof value !== 'string') return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }

    const originLat = parseCoordinate(query.originLat);
    const originLng = parseCoordinate(query.originLng);
    const destinationLat = parseCoordinate(query.destinationLat);
    const destinationLng = parseCoordinate(query.destinationLng);

    if (
      originLat === null || originLng === null ||
      destinationLat === null || destinationLng === null ||
      !isValidPoint({ lat: originLat, lng: originLng }) ||
      !isValidPoint({ lat: destinationLat, lng: destinationLng })
    ) {
      return response.status(400).json({
        message:
          'originLat, originLng, destinationLat and destinationLng are required as numbers.',
      });
    }

    let radiusMeters: number | undefined;
    if (typeof query.radiusMeters === 'string') {
      const parsed = Number(query.radiusMeters);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return response.status(400).json({ message: 'radiusMeters must be a positive number.' });
      }
      radiusMeters = parsed;
    }

    function parseOptionalDate(value: unknown, field: string): Date | undefined | { error: string } {
      if (value === undefined) return undefined;
      if (typeof value !== 'string') return { error: `${field} must be an ISO date string.` };
      const parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) return { error: `${field} is not a valid date.` };
      return parsed;
    }

    const departureAfter = parseOptionalDate(query.departureAfter, 'departureAfter');
    if (departureAfter && 'error' in departureAfter) {
      return response.status(400).json({ message: departureAfter.error });
    }

    const departureBefore = parseOptionalDate(query.departureBefore, 'departureBefore');
    if (departureBefore && 'error' in departureBefore) {
      return response.status(400).json({ message: departureBefore.error });
    }

    // Optional: rideType=carpool|shuttle (omit for both).
    const rideType = query.rideType;
    if (rideType !== undefined && rideType !== 'carpool' && rideType !== 'shuttle') {
      return response.status(400).json({ message: "rideType must be 'carpool' or 'shuttle'." });
    }

    const callerId = response.locals.userId as string;
    const prefs = await getSafetyPreferences(callerId);
    const womenOnly: WomenOnlyVisibility =
      prefs.womenOnlyStatus !== 'approved' ? 'hide' : prefs.preferWomenOnly ? 'only' : 'include';
    const matches = (
      await searchTrips({
        womenOnly,
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destinationLat, lng: destinationLng },
        radiusMeters,
        departureAfter: departureAfter as Date | undefined,
        departureBefore: departureBefore as Date | undefined,
        rideType: rideType as RideType | undefined,
      })
    ).filter((match) => match.trip.driver_id !== callerId); // never show a driver their own trip

    return response.status(200).json({
      count: matches.length,
      trips: matches.map((match) => ({
        id: match.trip.id,
        vehiclePlate: match.plate,
        vehicleModel: match.model,
        origin: { lat: match.trip.origin_lat, lng: match.trip.origin_lng },
        destination: { lat: match.trip.destination_lat, lng: match.trip.destination_lng },
        departureTime: match.trip.departure_time,
        seatsAvailable: match.seatsAvailable,
        seatCapacity: match.trip.seat_capacity,
        rideType: rideTypeOf(match.trip.seat_capacity),
        womenOnly: match.trip.women_only,
        originDistanceMeters: Math.round(match.originDistanceMeters),
        destinationDistanceMeters: Math.round(match.destinationDistanceMeters),
      })),
    });
  } catch (error) {
    console.error('Trip search error:', error);
    return response.status(500).json({ message: 'Unable to search trips.' });
  }
});

// --- Module 2 Step 5: route-overlap matching + stop reordering ---

// The real route-overlap matching from M1 Step 5, wired to live trips:
// ranks upcoming trips by how little EXTRA distance each would need to
// detour to also pick this rider up and drop them off, using each
// trip's actual current stop list — not just a radius around its fixed
// origin/destination (that's GET /api/trips/search, Step 2's simpler
// tool, still available for a plain "rides roughly this way" search).
app.post('/api/trips/match', requireAuth, async (request, response) => {
  try {
    const { pickup, dropoff, detourLimitMeters, eligibleForWomenOnly, departureAfter, rideType } =
      request.body ?? {};

    if (rideType !== undefined && rideType !== 'carpool' && rideType !== 'shuttle') {
      return response.status(400).json({ message: "rideType must be 'carpool' or 'shuttle'." });
    }

    if (!isValidPoint(pickup) || !isValidPoint(dropoff)) {
      return response.status(400).json({
        message: 'pickup and dropoff are required, each as { lat, lng } numbers.',
      });
    }

    if (typeof detourLimitMeters !== 'number' || detourLimitMeters <= 0) {
      return response.status(400).json({ message: 'detourLimitMeters is required and must be a positive number.' });
    }

    if (eligibleForWomenOnly !== undefined && typeof eligibleForWomenOnly !== 'boolean') {
      return response.status(400).json({ message: 'eligibleForWomenOnly must be a boolean if provided.' });
    }

    let parsedDepartureAfter: Date | undefined;
    if (departureAfter !== undefined) {
      if (typeof departureAfter !== 'string') {
        return response.status(400).json({ message: 'departureAfter must be an ISO date string.' });
      }
      parsedDepartureAfter = new Date(departureAfter);
      if (Number.isNaN(parsedDepartureAfter.getTime())) {
        return response.status(400).json({ message: 'departureAfter is not a valid date.' });
      }
    }

    // Module 4: eligibility comes from the server (admin-approved access),
    // never from the request body. The field is still accepted for
    // backwards compatibility but ignored.
    void eligibleForWomenOnly;
    const matchPrefs = await getSafetyPreferences(response.locals.userId as string);
    const matches = await matchTrips({
      pickup,
      dropoff,
      detourLimitMeters,
      eligibleForWomenOnly: matchPrefs.womenOnlyStatus === 'approved',
      onlyWomenOnly: matchPrefs.preferWomenOnly,
      departureAfter: parsedDepartureAfter,
      excludeDriverId: response.locals.userId as string,
      rideType: rideType as RideType | undefined,
    });

    return response.status(200).json({
      count: matches.length,
      matches: matches.map((match) => ({
        tripId: match.tripId,
        vehiclePlate: match.plate,
        vehicleModel: match.model,
        departureTime: match.departureTime,
        seatsAvailable: match.seatsAvailable,
        seatCapacity: match.seatCapacity,
        rideType: match.rideType,
        extraDistanceMeters: Math.round(match.extraDistanceMeters),
      })),
    });
  } catch (error) {
    console.error('Trip match error:', error);
    return response.status(500).json({ message: 'Unable to match trips.' });
  }
});

// Re-runs M1 Step 5's nearest-neighbour + 2-opt over a trip's current
// intermediate stops. Driver-only, and only on their own trip — tidies
// stop order after several riders have booked custom pickup/dropoff
// points one at a time (bestInsertion() only ever optimizes the single
// insertion being made, not the whole route).
app.post(
  '/api/trips/:id/reoptimize-stops',
  requireAuth,
  async (request, response) => {
    try {
      const tripId = request.params.id as string;
      const driverId = response.locals.userId as string;

      const result = await reoptimizeStops(driverId, tripId);

      if (!result.ok) {
        const statusCode = result.reason === 'trip_not_found' ? 404 : 403;
        const message =
          result.reason === 'trip_not_found'
            ? 'That trip does not exist.'
            : 'You can only reoptimize your own trips.';
        return response.status(statusCode).json({ message });
      }

      return response.status(200).json({
        message: 'Stops reoptimized.',
        stops: result.stops,
        totalDistanceMeters: Math.round(result.totalDistanceMeters),
      });
    } catch (error) {
      console.error('Reoptimize stops error:', error);
      return response.status(500).json({ message: 'Unable to reoptimize stops.' });
    }
  },
);

// --- Module 2 Step 3: concurrency-safe booking + seat allocation ---

// Every scheduled shuttle in the next week (fixed routes riders can browse).
app.get('/api/trips/shuttles', requireAuth, async (_request, response) => {
  try {
    const shuttles = await listUpcomingShuttles(response.locals.userId as string);
    return response.status(200).json({ shuttles });
  } catch (error) {
    console.error('List shuttles error:', error);
    return response.status(500).json({ message: 'Unable to load shuttles.' });
  }
});

// Seat map for one trip: capacity and which seats are taken (never who
// holds them). Any signed-in employee can look before booking.
app.get('/api/trips/:id/seats', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    const seats = await getTripSeats(tripId);
    if (!seats) return response.status(404).json({ message: 'That trip does not exist.' });
    return response.status(200).json({ seats });
  } catch (error) {
    console.error('Trip seats error:', error);
    return response.status(500).json({ message: 'Unable to load the seats.' });
  }
});

// Books seats on a trip for the authenticated caller: one by default,
// `seatCount` (1-6) for a group, or exactly the `seats` picked on the
// seat map. Open to any signed-in employee.
app.post('/api/trips/:id/book', requireAuth, requireVerified, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    const riderId = response.locals.userId as string;

    const { pickup, dropoff, detourLimitMeters, seatCount, seats } = request.body ?? {};

    if (
      seatCount !== undefined &&
      (!Number.isInteger(seatCount) || seatCount < 1 || seatCount > MAX_SEATS_PER_BOOKING)
    ) {
      return response.status(400).json({ message: `seatCount must be a whole number from 1 to ${MAX_SEATS_PER_BOOKING}.` });
    }
    if (
      seats !== undefined &&
      (!Array.isArray(seats) || seats.length === 0 || seats.length > MAX_SEATS_PER_BOOKING ||
        !seats.every((seat: unknown) => Number.isInteger(seat)))
    ) {
      return response.status(400).json({ message: `seats must be a list of 1 to ${MAX_SEATS_PER_BOOKING} seat numbers.` });
    }
    if (seats !== undefined && seatCount !== undefined && seats.length !== seatCount) {
      return response.status(400).json({ message: 'seatCount must match the number of seats picked.' });
    }

    const hasPickup = pickup !== undefined;
    const hasDropoff = dropoff !== undefined;
    if (hasPickup !== hasDropoff) {
      return response.status(400).json({ message: 'pickup and dropoff must both be provided, or both omitted.' });
    }
    if (hasPickup && !isValidPoint(pickup)) {
      return response.status(400).json({ message: 'pickup must be { lat, lng } with numeric values.' });
    }
    if (hasDropoff && !isValidPoint(dropoff)) {
      return response.status(400).json({ message: 'dropoff must be { lat, lng } with numeric values.' });
    }
    if (detourLimitMeters !== undefined && (typeof detourLimitMeters !== 'number' || detourLimitMeters <= 0)) {
      return response.status(400).json({ message: 'detourLimitMeters must be a positive number if provided.' });
    }

    const result = await bookTrip(riderId, tripId, {
      pickup: hasPickup ? pickup : undefined,
      dropoff: hasDropoff ? dropoff : undefined,
      detourLimitMeters,
      seatCount,
      seats,
    });

    if (!result.ok) {
      const messages: Record<typeof result.reason, string> = {
        trip_not_found: 'That trip does not exist.',
        trip_not_bookable: 'That trip is no longer open for booking.',
        trip_departed: 'That trip has already departed.',
        already_booked: 'You already have an active booking on this trip.',
        own_trip: 'You are driving this trip, so you cannot book a seat on it.',
        wallet_negative: 'Your wallet balance is below zero. Top up before booking a new ride.',
        women_only: 'This is a women-only ride. Request women-only access in Safety settings.',
        detour_too_large: 'Your pickup/dropoff would add too much detour to this trip.',
        invalid_seats: 'Those seats do not exist on this vehicle.',
        seat_taken: 'Someone just took one of those seats. Please pick again.',
      };

      const statusCode = result.reason === 'trip_not_found' ? 404
        : result.reason === 'women_only' ? 403
        : result.reason === 'detour_too_large' ? 422
        : result.reason === 'invalid_seats' ? 400
        : 409;
      // `code` lets the app react (e.g. offer to open the Wallet on wallet_negative).
      return response.status(statusCode).json({ message: messages[result.reason], code: result.reason });
    }

    if (result.waitlisted) {
      return response.status(202).json({
        message: `Trip is full — you're on the waitlist, position ${result.waitlistPosition}.`,
        bookingId: result.bookingId,
        waitlisted: true,
        waitlistPosition: result.waitlistPosition,
        seatCount: result.seatCount,
      });
    }

    return response.status(201).json({
      message: 'Booking confirmed.',
      bookingId: result.bookingId,
      waitlisted: false,
      seatNumber: result.seatNumber,
      seatNumbers: result.seatNumbers,
    });
  } catch (error) {
    console.error('Booking error:', error);
    return response.status(500).json({ message: 'Unable to complete the booking.' });
  }
});

// Cancels one of the caller's own bookings and frees the seat.
app.post('/api/bookings/:id/cancel', requireAuth, async (request, response) => {
  try {
    const bookingId = request.params.id as string;
    const riderId = response.locals.userId as string;

    const result = await cancelBooking(riderId, bookingId);

    if (!result.ok) {
      const messages: Record<typeof result.reason, string> = {
        not_found: 'That booking does not exist.',
        not_your_booking: 'You can only cancel your own bookings.',
        already_cancelled: 'That booking is already cancelled.',
      };

      const statusCode = result.reason === 'not_found' ? 404
        : result.reason === 'not_your_booking' ? 403
        : 409;
      return response.status(statusCode).json({ message: messages[result.reason] });
    }

    return response.status(200).json({ message: 'Booking cancelled.' });
  } catch (error) {
    console.error('Cancel booking error:', error);
    return response.status(500).json({ message: 'Unable to cancel the booking.' });
  }
});

// Lists the caller's own bookings, each with its trip's basic details.
app.get('/api/bookings/mine', requireAuth, async (_request, response) => {
  try {
    const bookings = await listBookingsForRider(response.locals.userId as string);

    return response.status(200).json({
      bookings: bookings.map((row) => ({
        id: row.id,
        status: row.status,
        seatNumber: row.seat_number,
        seatNumbers: row.seat_numbers ?? (row.seat_number !== null ? [row.seat_number] : []),
        seatCount: row.seat_count,
        createdAt: row.created_at,
        pickup: row.pickup_lat !== null ? { lat: row.pickup_lat, lng: row.pickup_lng } : null,
        dropoff: row.dropoff_lat !== null ? { lat: row.dropoff_lat, lng: row.dropoff_lng } : null,
        trip: {
          id: row.trip_id,
          origin: { lat: row.origin_lat, lng: row.origin_lng },
          destination: { lat: row.destination_lat, lng: row.destination_lng },
          departureTime: row.departure_time,
          status: row.trip_status,
          vehiclePlate: row.plate,
          vehicleModel: row.model,
          seatCapacity: row.seat_capacity,
        },
      })),
    });
  } catch (error) {
    console.error('List bookings error:', error);
    return response.status(500).json({ message: 'Unable to load bookings.' });
  }
});

// --- Module 2 Step 4: group packing ---

// Plans how a batch of groups (each a party that must stay together on
// one shuttle) should be distributed across a set of trips with known
// spare capacity, using First-Fit-Decreasing or Best-Fit-Decreasing.
// This is a planning/preview tool, not a booking action: it computes an
// assignment and returns it, but doesn't create any bookings itself —
// there's no "pending group signup" concept in the schema yet, so a
// human (or a future caller) still issues the individual
// POST /api/trips/:id/book calls Step 3 already built, informed by this
// plan. Deliberately open to any authenticated role, same reasoning as
// trip search: this is a read-only planning computation, not an action
// on anyone's data.
app.post('/api/trips/pack', requireAuth, async (request, response) => {
  try {
    const { groupSizes, binCapacities, strategy } = request.body ?? {};

    function isPositiveIntegerArray(value: unknown): value is number[] {
      return (
        Array.isArray(value) &&
        value.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)
      );
    }

    if (!isPositiveIntegerArray(groupSizes)) {
      return response.status(400).json({
        message: 'groupSizes is required: an array of positive whole numbers.',
      });
    }

    if (!isPositiveIntegerArray(binCapacities)) {
      return response.status(400).json({
        message: 'binCapacities is required: an array of positive whole numbers.',
      });
    }

    const chosenStrategy = strategy === 'first-fit' ? 'first-fit' : 'best-fit';

    const result =
      chosenStrategy === 'first-fit'
        ? firstFitDecreasing(groupSizes, binCapacities)
        : bestFitDecreasing(groupSizes, binCapacities);

    return response.status(200).json({
      strategy: chosenStrategy,
      assignments: result.assignments,
      unassignedGroupIndexes: result.unassignedGroupIndexes,
    });
  } catch (error) {
    console.error('Group packing error:', error);
    return response.status(500).json({ message: 'Unable to compute a packing plan.' });
  }
});

// =====================================================================
// Module 4: Safety Layer + Real-time Tracking
// =====================================================================

// Manual SOS is cheap to send but expensive to receive (emails, admin
// pages) — cap it per IP so a stuck button or a script can't flood it.
const sosLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many SOS requests. If this is an emergency, call 119.' },
});

// The driver's own trips (scheduled / in progress / completed today) —
// the driver's "My trips" list with Start / Complete actions.
app.get('/api/trips/mine', requireAuth, async (_request, response) => {
  try {
    const trips = await listDriverTrips(response.locals.userId as string);
    return response.status(200).json({
      trips: trips.map((trip) => ({
        id: trip.id,
        status: trip.status,
        departureTime: trip.departure_time,
        startedAt: trip.started_at,
        origin: { lat: trip.origin_lat, lng: trip.origin_lng },
        destination: { lat: trip.destination_lat, lng: trip.destination_lng },
        seatCapacity: trip.seat_capacity,
        seatsBooked: trip.seats_booked,
        vehiclePlate: trip.plate,
        vehicleModel: trip.model,
      })),
    });
  } catch (error) {
    console.error('List driver trips error:', error);
    return response.status(500).json({ message: 'Unable to load your trips.' });
  }
});

// Driver starts a trip: scheduled -> in_progress. Computes and stores the
// planned route polyline the anomaly detector measures against.
app.post('/api/trips/:id/start', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });

    const driverId = response.locals.userId as string;
    const result = await startTrip(driverId, tripId);

    if (!result.ok) {
      const messages: Record<typeof result.reason, string> = {
        not_found: 'That trip does not exist.',
        not_your_trip: 'You can only start your own trips.',
        not_scheduled: 'Only a scheduled trip can be started.',
      };
      const status = result.reason === 'not_found' ? 404 : result.reason === 'not_your_trip' ? 403 : 409;
      return response.status(status).json({ message: messages[result.reason] });
    }

    startTracking(tripId);
    broadcastToTrip(tripId, { type: 'trip_status', tripId, status: 'in_progress', startedAt: result.startedAt });
    // Module 4: email the emergency contacts of anyone on board who shares their trips.
    notifyTripShare(tripId, 'started').catch((error) => console.error('Trip share (started) failed:', error));

    return response.status(200).json({
      message: 'Trip started.',
      startedAt: result.startedAt,
      routePath: result.routePath,
    });
  } catch (error) {
    console.error('Start trip error:', error);
    return response.status(500).json({ message: 'Unable to start the trip.' });
  }
});

app.post('/api/trips/:id/complete', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });

    const result = await completeTrip(response.locals.userId as string, tripId);

    if (!result.ok) {
      const messages: Record<typeof result.reason, string> = {
        not_found: 'That trip does not exist.',
        not_your_trip: 'You can only complete your own trips.',
        not_in_progress: 'Only a trip in progress can be completed.',
      };
      const status = result.reason === 'not_found' ? 404 : result.reason === 'not_your_trip' ? 403 : 409;
      return response.status(status).json({ message: messages[result.reason] });
    }

    // Stops tracking, tells the trip room, settles fares (Module 3) and
    // sends "arrived" notices (Module 4). See trips/trip-finish.ts.
    const { fareTotalCents } = await afterTripCompleted(tripId, { auto: false });
    return response.status(200).json({ message: 'Trip completed.', fareTotalCents });
  } catch (error) {
    console.error('Complete trip error:', error);
    return response.status(500).json({ message: 'Unable to complete the trip.' });
  }
});

// Driver: who's on my trip, and who's waiting (the Home "Requests" view).
// Bookings are instant (first come, first seated) and a full trip has a
// FIFO waitlist, so "requests" = the people waiting for a seat to free up.
app.get('/api/trips/:id/passengers', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });

    const access = await getTripAccess(response.locals.userId as string, tripId);
    if (access !== 'driver') {
      return response.status(403).json({ message: 'Only the trip driver can see its passengers.' });
    }
    const passengers = await listTripPassengers(tripId);
    return response.status(200).json({ passengers });
  } catch (error) {
    console.error('Trip passengers error:', error);
    return response.status(500).json({ message: 'Unable to load passengers.' });
  }
});

// Driver Home's seat-fill card: this week's trips and how full they are.
app.get('/api/driver/summary', requireAuth, async (_request, response) => {
  try {
    const summary = await getDriverWeekSummary(response.locals.userId as string);
    return response.status(200).json({ summary });
  } catch (error) {
    console.error('Driver summary error:', error);
    return response.status(500).json({ message: 'Unable to load your driving summary.' });
  }
});

// Initial snapshot for the live-trip screen (route, last position, recent
// alerts). After this the app switches to the WebSocket for updates.
app.get('/api/trips/:id/live', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });

    const access = await getTripAccess(response.locals.userId as string, tripId);
    if (!access) {
      return response.status(403).json({ message: 'You are not on this trip.' });
    }

    const trip = await getLiveTrip(tripId);
    if (!trip) return response.status(404).json({ message: 'That trip does not exist.' });

    const alerts = await listAlerts({ tripId });
    return response.status(200).json({ access, trip, alerts: alerts.slice(0, 20) });
  } catch (error) {
    console.error('Live trip error:', error);
    return response.status(500).json({ message: 'Unable to load the trip.' });
  }
});

// Manual SOS. tripId is optional: the button works even off-trip. When a
// tripId is given, the caller must actually be on that trip.
app.post('/api/sos', sosLimiter, requireAuth, async (request, response) => {
  try {
    const userId = response.locals.userId as string;
    const { tripId, location, message } = request.body ?? {};

    if (tripId !== undefined && tripId !== null) {
      if (!isUuid(tripId)) return response.status(400).json({ message: 'tripId is not valid.' });
      const access = await getTripAccess(userId, tripId);
      if (!access) return response.status(403).json({ message: 'You are not on this trip.' });
    }

    if (location !== undefined && location !== null && !isValidPoint(location)) {
      return response.status(400).json({ message: 'location must be { lat, lng } numbers.' });
    }

    if (message !== undefined && (typeof message !== 'string' || message.length > 500)) {
      return response.status(400).json({ message: 'message must be text under 500 characters.' });
    }

    const alert = await raiseAlert({
      tripId: tripId ?? null,
      raisedBy: userId,
      level: 'sos',
      source: 'manual',
      location: location ?? null,
      message: typeof message === 'string' ? message.trim() : '',
    });

    return response.status(201).json({
      message: 'SOS sent. Admins and your emergency contacts are being notified.',
      alert,
    });
  } catch (error) {
    console.error('SOS error:', error);
    return response.status(500).json({ message: 'Unable to send SOS. If this is an emergency, call 119.' });
  }
});

// "I'm safe": the person who pressed SOS closes it themselves. Admins and
// their emergency contacts are told.
app.post('/api/sos/:id/safe', requireAuth, async (request, response) => {
  try {
    const alertId = request.params.id as string;
    if (!isUuid(alertId)) return response.status(404).json({ message: 'That SOS does not exist.' });
    const result = await markSafe(alertId, response.locals.userId as string);
    if (!result.ok) {
      const map = {
        not_found: [404, 'That SOS does not exist.'],
        not_yours: [403, 'Only the person who sent this SOS can mark it safe.'],
        already_resolved: [409, 'This SOS is already closed.'],
      } as const;
      const [status, message] = map[result.reason];
      return response.status(status).json({ message });
    }
    return response.status(200).json({ message: 'Marked safe. Admins and your contacts are being told.', alert: result.alert });
  } catch (error) {
    console.error('Mark safe error:', error);
    return response.status(500).json({ message: 'Unable to update the SOS.' });
  }
});

// My SOS alerts that are still open (the SOS screen shows their status).
app.get('/api/me/sos', requireAuth, async (_request, response) => {
  try {
    return response.status(200).json({ alerts: await activeSosFor(response.locals.userId as string) });
  } catch (error) {
    console.error('My SOS error:', error);
    return response.status(500).json({ message: 'Unable to load your SOS status.' });
  }
});

// --- Safety preferences (the signed-in user's own) ---

app.get('/api/me/safety-preferences', requireAuth, async (_request, response) => {
  try {
    return response.status(200).json({ preferences: await getSafetyPreferences(response.locals.userId as string) });
  } catch (error) {
    console.error('Safety preferences error:', error);
    return response.status(500).json({ message: 'Unable to load safety settings.' });
  }
});

app.patch('/api/me/safety-preferences', requireAuth, async (request, response) => {
  try {
    const { preferWomenOnly, shareTripsWithContacts } = request.body ?? {};
    if (preferWomenOnly !== undefined && typeof preferWomenOnly !== 'boolean') {
      return response.status(400).json({ message: 'preferWomenOnly must be true or false.' });
    }
    if (shareTripsWithContacts !== undefined && typeof shareTripsWithContacts !== 'boolean') {
      return response.status(400).json({ message: 'shareTripsWithContacts must be true or false.' });
    }
    const result = await updateSafetyPreferences(response.locals.userId as string, {
      preferWomenOnly,
      shareTripsWithContacts,
    });
    if (!result.ok) {
      return response.status(403).json({
        message: 'Women-only access must be approved by an admin first.',
        code: 'women_only_not_approved',
      });
    }
    return response.status(200).json({ preferences: result.preferences });
  } catch (error) {
    console.error('Update safety preferences error:', error);
    return response.status(500).json({ message: 'Unable to save safety settings.' });
  }
});

app.post('/api/me/safety-preferences/women-only', requireAuth, async (request, response) => {
  try {
    const { action } = request.body ?? {};
    if (action !== 'request' && action !== 'withdraw') {
      return response.status(400).json({ message: "action must be 'request' or 'withdraw'." });
    }
    const result = await requestWomenOnly(response.locals.userId as string, action);
    if (!result.ok) {
      const messages = {
        already_approved: 'You already have women-only access.',
        already_pending: 'Your request is already waiting for an admin.',
        not_pending: 'There is no pending request to withdraw.',
      };
      return response.status(409).json({ message: messages[result.reason] });
    }
    return response.status(200).json({
      message: action === 'request' ? 'Request sent. An admin will review it.' : 'Request withdrawn.',
      preferences: result.preferences,
    });
  } catch (error) {
    console.error('Women-only request error:', error);
    return response.status(500).json({ message: 'Unable to update your request.' });
  }
});

// --- Emergency contacts (the signed-in user's own) ---

app.get('/api/me/emergency-contacts', requireAuth, async (_request, response) => {
  try {
    const contacts = await listContacts(response.locals.userId as string);
    return response.status(200).json({ contacts, max: MAX_CONTACTS_PER_USER });
  } catch (error) {
    console.error('List contacts error:', error);
    return response.status(500).json({ message: 'Unable to load emergency contacts.' });
  }
});

app.post('/api/me/emergency-contacts', requireAuth, async (request, response) => {
  try {
    const { name, phone, email } = request.body ?? {};

    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
      return response.status(400).json({ message: 'Please enter the contact’s name.' });
    }
    const cleanPhone = typeof phone === 'string' ? phone.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!cleanPhone && !cleanEmail) {
      return response.status(400).json({ message: 'Add a phone number or an email (or both).' });
    }
    if (cleanPhone.length > 25) {
      return response.status(400).json({ message: 'Phone number is too long.' });
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return response.status(400).json({ message: 'Please enter a valid email address.' });
    }

    const result = await addContact(response.locals.userId as string, {
      name: name.trim(),
      phone: cleanPhone,
      email: cleanEmail,
    });

    if (!result.ok) {
      return response.status(409).json({
        message: `You can save up to ${MAX_CONTACTS_PER_USER} emergency contacts.`,
      });
    }
    return response.status(201).json({ message: 'Contact added.', contact: result.contact });
  } catch (error) {
    console.error('Add contact error:', error);
    return response.status(500).json({ message: 'Unable to add the contact.' });
  }
});

app.delete('/api/me/emergency-contacts/:id', requireAuth, async (request, response) => {
  try {
    const contactId = request.params.id as string;
    if (!isUuid(contactId)) return response.status(404).json({ message: 'Contact not found.' });

    const deleted = await deleteContact(response.locals.userId as string, contactId);
    if (!deleted) return response.status(404).json({ message: 'Contact not found.' });
    return response.status(200).json({ message: 'Contact removed.' });
  } catch (error) {
    console.error('Delete contact error:', error);
    return response.status(500).json({ message: 'Unable to remove the contact.' });
  }
});

// --- Admin: safety alert inbox ---

app.get('/api/admin/alerts', requireAuth, requireRole('admin'), async (request, response) => {
  try {
    const status = request.query.status;
    const validStatus =
      status === 'open' || status === 'acknowledged' || status === 'resolved' ? status : undefined;
    const alerts = await listAlerts({ status: validStatus });
    return response.status(200).json({ alerts });
  } catch (error) {
    console.error('List alerts error:', error);
    return response.status(500).json({ message: 'Unable to load alerts.' });
  }
});

app.post('/api/admin/alerts/:id/:action', requireAuth, requireRole('admin'), async (request, response) => {
  try {
    const alertId = request.params.id as string;
    const action = request.params.action;
    if (!isUuid(alertId)) return response.status(404).json({ message: 'Alert not found.' });
    if (action !== 'acknowledge' && action !== 'resolve') {
      return response.status(404).json({ message: 'Unknown action.' });
    }

    const result = await updateAlertStatus(
      alertId,
      response.locals.userId as string,
      action === 'acknowledge' ? 'acknowledged' : 'resolved',
    );

    if (!result.ok) {
      return result.reason === 'not_found'
        ? response.status(404).json({ message: 'Alert not found.' })
        : response.status(409).json({ message: `This alert can't be ${action}d from its current status.` });
    }
    return response.status(200).json({ alert: result.alert });
  } catch (error) {
    console.error('Update alert error:', error);
    return response.status(500).json({ message: 'Unable to update the alert.' });
  }
});

// =====================================================================
// Module 3: Wallet
// =====================================================================

const topupLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many top-ups. Please wait a minute.' },
});

// My wallet: balance, recent transactions, and estimated fares for my
// upcoming confirmed rides.
app.get('/api/wallet', requireAuth, async (_request, response) => {
  try {
    const userId = response.locals.userId as string;
    const [balanceCents, transactions, upcoming] = await Promise.all([
      getBalanceCents(userId),
      listLedger(userId, 50),
      upcomingFares(userId),
    ]);
    return response.status(200).json({
      currency: CURRENCY,
      balanceCents,
      transactions,
      upcoming,
      rates: { carpoolPerKmCents: ratePerKmCents(1), shuttlePerKmCents: ratePerKmCents(60) },
      topupLimits: { minCents: TOPUP_MIN_CENTS, maxCents: TOPUP_MAX_CENTS, dailyMaxCents: TOPUP_DAILY_MAX_CENTS },
    });
  } catch (error) {
    console.error('Wallet error:', error);
    return response.status(500).json({ message: 'Unable to load your wallet.' });
  }
});

// Demo top-up. There's no payment gateway: the money is clearly labelled
// "Demo top-up" in the ledger. A real deployment would credit the wallet
// from a payment provider's webhook instead.
app.post('/api/wallet/topup', topupLimiter, requireAuth, async (request, response) => {
  try {
    const { amountCents } = request.body ?? {};
    const result = await topUp(response.locals.userId as string, amountCents);
    if (!result.ok) {
      return response.status(400).json({
        message:
          result.reason === 'daily_limit'
            ? `Daily top-up limit is ${CURRENCY} ${(TOPUP_DAILY_MAX_CENTS / 100).toLocaleString()}.`
            : `Top up between ${CURRENCY} ${TOPUP_MIN_CENTS / 100} and ${CURRENCY} ${(TOPUP_MAX_CENTS / 100).toLocaleString()} (whole cents).`,
      });
    }
    return response.status(201).json({ message: 'Wallet topped up.', balanceCents: result.balanceCents });
  } catch (error) {
    console.error('Top-up error:', error);
    return response.status(500).json({ message: 'Unable to top up.' });
  }
});

// How a trip's fuel cost is (or will be) split. Driver and admins see
// every passenger; a passenger sees their own share and the totals.
app.get('/api/trips/:id/fare', requireAuth, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    const userId = response.locals.userId as string;
    const access = await getTripAccess(userId, tripId);
    if (!access) return response.status(403).json({ message: 'You are not on this trip.' });

    const built = await buildTripFare(tripId);
    if (!built) return response.status(404).json({ message: 'That trip does not exist.' });
    const { trip, fare } = built;

    const names = await pool.query<{ id: string; full_name: string }>(
      'SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])',
      [fare.riders.map((r) => r.riderId)],
    );
    const nameOf = new Map(names.rows.map((r) => [r.id, r.full_name]));
    const riders = fare.riders
      .filter((r) => access !== 'rider' || r.riderId === userId)
      .map((r) => ({ ...r, riderName: nameOf.get(r.riderId) ?? 'Passenger' }));

    return response.status(200).json({
      currency: CURRENCY,
      settled: Boolean(trip.fare_settled_at),
      settledAt: trip.fare_settled_at,
      // Completed before the wallet existed: marked settled, never charged.
      preWallet: Boolean(trip.fare_settled_at) && trip.fare_total_cents === null,
      estimate: trip.status !== 'completed',
      access,
      fare: { ...fare, riders, passengerCount: fare.riders.length },
    });
  } catch (error) {
    console.error('Trip fare error:', error);
    return response.status(500).json({ message: 'Unable to load the fare.' });
  }
});

// =====================================================================
// Module 5 (part 1): shuttle admin web dashboard API — admins only.
// The web app (greenpath-admin) reads these; the live map and alert
// inbox additionally use the WebSocket admin feed / trip rooms.
// =====================================================================

const adminOnly = [requireAuth, requireRole('admin')];

app.get('/api/admin/overview', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json({ overview: await getOverview() });
  } catch (error) {
    console.error('Admin overview error:', error);
    return response.status(500).json({ message: 'Unable to load the overview.' });
  }
});

// Schedule a shuttle trip (8+ seat vehicle), optionally repeating on
// weekdays or daily for the next REPEAT_HORIZON_DAYS days. Only admins
// schedule shuttles; employees offer carpools from the app.
app.post('/api/admin/trips', ...adminOnly, async (request, response) => {
  try {
    const { vehicleId, origin, destination, departureTime, repeat, utcOffsetMinutes, womenOnly } =
      request.body ?? {};

    if (typeof vehicleId !== 'string' || !isUuid(vehicleId)) {
      return response.status(400).json({ message: 'Choose a vehicle.' });
    }
    if (!isValidPoint(origin) || !isValidPoint(destination)) {
      return response.status(400).json({ message: 'Choose where the shuttle starts and ends.' });
    }
    const departure = typeof departureTime === 'string' ? new Date(departureTime) : null;
    if (!departure || Number.isNaN(departure.getTime())) {
      return response.status(400).json({ message: 'departureTime must be an ISO date string.' });
    }
    const repeatRule = repeat ?? 'once';
    if (repeatRule !== 'once' && repeatRule !== 'weekdays' && repeatRule !== 'daily') {
      return response.status(400).json({ message: "repeat must be 'once', 'weekdays' or 'daily'." });
    }
    const offset = utcOffsetMinutes ?? 0;
    if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > 14 * 60) {
      return response.status(400).json({ message: 'utcOffsetMinutes must be a number of minutes.' });
    }
    if (womenOnly !== undefined && typeof womenOnly !== 'boolean') {
      return response.status(400).json({ message: 'womenOnly must be true or false.' });
    }

    const result = await createShuttleTrips({
      vehicleId,
      origin,
      destination,
      departureTime: departure,
      repeat: repeatRule,
      utcOffsetMinutes: offset,
      womenOnly: womenOnly ?? false,
    });

    if (!result.ok) {
      const messages = {
        vehicle_not_found: [404, 'That vehicle does not exist.'],
        vehicle_inactive: [409, 'That vehicle is deactivated. Activate it in Fleet first.'],
        not_a_shuttle: [400, `Shuttle trips need a vehicle with ${SHUTTLE_MIN_SEATS} or more seats.`],
        departure_in_past: [400, 'The departure time has already passed.'],
        no_days: [400, 'No weekdays fall in that period. Pick a weekday or another repeat.'],
      } as const;
      const [status, message] = messages[result.reason];
      return response.status(status).json({ message });
    }

    return response.status(201).json({
      message:
        result.trips.length === 1
          ? `Shuttle trip created. ${result.driverName} is driving.`
          : `${result.trips.length} shuttle trips created. ${result.driverName} is driving.`,
      created: result.trips.length,
      tripIds: result.trips.map((trip) => trip.id),
    });
  } catch (error) {
    console.error('Admin create shuttle error:', error);
    return response.status(500).json({ message: 'Unable to create the shuttle trip.' });
  }
});

app.get('/api/admin/trips', ...adminOnly, async (request, response) => {
  try {
    const { status, from, to, search } = request.query;
    const validStatus =
      status === 'scheduled' || status === 'in_progress' || status === 'completed' || status === 'cancelled'
        ? status
        : undefined;
    const parseDate = (value: unknown) => {
      if (typeof value !== 'string' || !value) return undefined;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    };
    const trips = await listTrips({
      status: validStatus,
      from: parseDate(from),
      to: parseDate(to),
      search: typeof search === 'string' && search.trim() ? search.trim().slice(0, 100) : undefined,
    });
    return response.status(200).json({ trips });
  } catch (error) {
    console.error('Admin trips error:', error);
    return response.status(500).json({ message: 'Unable to load trips.' });
  }
});

app.get('/api/admin/trips/:id', ...adminOnly, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    const trip = await getTrip(tripId);
    if (!trip) return response.status(404).json({ message: 'That trip does not exist.' });
    const [passengers, alerts, live] = await Promise.all([
      listTripPassengers(tripId),
      listAlerts({ tripId }),
      getLiveTrip(tripId),
    ]);
    return response.status(200).json({ trip, passengers, alerts, lastLocation: live?.lastLocation ?? null });
  } catch (error) {
    console.error('Admin trip detail error:', error);
    return response.status(500).json({ message: 'Unable to load the trip.' });
  }
});

app.post('/api/admin/trips/:id/cancel', ...adminOnly, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    const result = await cancelTrip(tripId);
    if (!result.ok) {
      return result.reason === 'not_found'
        ? response.status(404).json({ message: 'That trip does not exist.' })
        : response.status(409).json({ message: 'Only a trip that has not started yet can be cancelled.' });
    }
    broadcastToTrip(tripId, { type: 'trip_status', tripId, status: 'cancelled' });
    return response.status(200).json({ message: 'Trip cancelled.', cancelledBookings: result.cancelledBookings });
  } catch (error) {
    console.error('Admin cancel trip error:', error);
    return response.status(500).json({ message: 'Unable to cancel the trip.' });
  }
});

app.get('/api/admin/live', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json({ trips: await listLiveTrips() });
  } catch (error) {
    console.error('Admin live error:', error);
    return response.status(500).json({ message: 'Unable to load live trips.' });
  }
});

app.get('/api/admin/vehicles', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json({ vehicles: await listVehicles() });
  } catch (error) {
    console.error('Admin vehicles error:', error);
    return response.status(500).json({ message: 'Unable to load vehicles.' });
  }
});

app.post('/api/admin/vehicles/:id/active', ...adminOnly, async (request, response) => {
  try {
    const vehicleId = request.params.id as string;
    const { isActive } = request.body ?? {};
    if (!isUuid(vehicleId)) return response.status(404).json({ message: 'Vehicle not found.' });
    if (typeof isActive !== 'boolean') return response.status(400).json({ message: 'isActive must be true or false.' });
    const updated = await setVehicleActive(vehicleId, isActive);
    if (!updated) return response.status(404).json({ message: 'Vehicle not found.' });
    return response.status(200).json({ message: isActive ? 'Vehicle activated.' : 'Vehicle deactivated.' });
  } catch (error) {
    console.error('Admin vehicle active error:', error);
    return response.status(500).json({ message: 'Unable to update the vehicle.' });
  }
});

app.get('/api/admin/employees', ...adminOnly, async (request, response) => {
  try {
    const search = typeof request.query.search === 'string' ? request.query.search.trim().slice(0, 100) : '';
    const womenOnly = request.query.womenOnly;
    const validWomenOnly =
      womenOnly === 'none' || womenOnly === 'pending' || womenOnly === 'approved' || womenOnly === 'rejected'
        ? womenOnly
        : undefined;
    return response.status(200).json({ employees: await listEmployees(search || undefined, validWomenOnly) });
  } catch (error) {
    console.error('Admin employees error:', error);
    return response.status(500).json({ message: 'Unable to load employees.' });
  }
});

app.post('/api/admin/employees/:id/role', ...adminOnly, async (request, response) => {
  try {
    const userId = request.params.id as string;
    const { role } = request.body ?? {};
    if (!isUuid(userId)) return response.status(404).json({ message: 'Employee not found.' });
    if (role !== 'admin' && role !== 'rider') {
      return response.status(400).json({ message: "role must be 'admin' or 'rider' (normal employee)." });
    }
    const result = await setEmployeeRole(response.locals.userId as string, userId, role);
    if (!result.ok) {
      const messages = {
        not_found: [404, 'Employee not found.'],
        self: [409, "You can't change your own role."],
        last_admin: [409, "You can't remove the last admin."],
      } as const;
      const [status, message] = messages[result.reason];
      return response.status(status).json({ message });
    }
    return response.status(200).json({ message: role === 'admin' ? 'Made admin.' : 'Admin access removed.' });
  } catch (error) {
    console.error('Admin set role error:', error);
    return response.status(500).json({ message: 'Unable to change the role.' });
  }
});

// Women-only access decisions (Module 4).
app.post('/api/admin/employees/:id/women-only', ...adminOnly, async (request, response) => {
  try {
    const userId = request.params.id as string;
    if (!isUuid(userId)) return response.status(404).json({ message: 'That employee does not exist.' });
    const { decision } = request.body ?? {};
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'revoke') {
      return response.status(400).json({ message: "decision must be 'approve', 'reject' or 'revoke'." });
    }
    const result = await decideWomenOnly(response.locals.userId as string, userId, decision);
    if (!result.ok) {
      return result.reason === 'user_not_found'
        ? response.status(404).json({ message: 'That employee does not exist.' })
        : response.status(409).json({
            message: decision === 'revoke' ? 'This employee does not have women-only access.' : 'There is no pending request to decide.',
          });
    }
    return response.status(200).json({ message: 'Saved.', womenOnlyStatus: result.status });
  } catch (error) {
    console.error('Women-only decision error:', error);
    return response.status(500).json({ message: 'Unable to save the decision.' });
  }
});

// The full driven GPS track of a trip. Admin-only (location data protection).
app.get('/api/admin/trips/:id/track', ...adminOnly, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    return response.status(200).json({ ...(await getTripTrack(tripId)), retentionDays: retentionDaysFromEnv() });
  } catch (error) {
    console.error('Trip track error:', error);
    return response.status(500).json({ message: 'Unable to load the track.' });
  }
});

// =====================================================================
// Admin: activity log, database browser, database health
// =====================================================================

function sendBrowserError(response: express.Response, error: unknown, what: string) {
  if (error instanceof BrowserError) return response.status(error.status).json({ message: error.message });
  console.error(`${what} error:`, error);
  return response.status(500).json({ message: `Unable to ${what.toLowerCase()}.` });
}

function parseListQuery(query: express.Request['query']) {
  let filters: Filter[] = [];
  if (typeof query.filters === 'string' && query.filters) {
    try {
      const parsed = JSON.parse(query.filters);
      if (Array.isArray(parsed)) filters = parsed.slice(0, 10);
    } catch {
      throw new BrowserError(400, 'filters must be JSON.');
    }
  }
  return {
    search: typeof query.search === 'string' ? query.search.slice(0, 200) : undefined,
    filters,
    sort: typeof query.sort === 'string' ? query.sort : undefined,
    dir: query.dir === 'desc' ? ('desc' as const) : query.dir === 'asc' ? ('asc' as const) : undefined,
    page: Number(query.page) || 1,
    pageSize: Number(query.pageSize) || 50,
  };
}

app.get('/api/admin/activity', ...adminOnly, async (request, response) => {
  try {
    const q = request.query;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
    const date = (v: unknown) => {
      const d = typeof v === 'string' && v ? new Date(v) : null;
      return d && !Number.isNaN(d.getTime()) ? d : undefined;
    };
    const entries = await listActivity({
      action: str(q.action),
      actor: str(q.actor),
      entityType: str(q.entityType),
      entityId: str(q.entityId),
      outcome: q.outcome === 'ok' || q.outcome === 'failed' ? q.outcome : undefined,
      q: str(q.q),
      from: date(q.from),
      to: date(q.to),
      beforeId: /^\d+$/.test(String(q.before ?? '')) ? String(q.before) : undefined,
      limit: Number(q.limit) || 100,
    });
    return response.status(200).json({ entries, retentionDays: activityRetentionDays() });
  } catch (error) {
    return sendBrowserError(response, error, 'Load activity');
  }
});

app.get('/api/admin/activity/actions', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json({ actions: await activityActions() });
  } catch (error) {
    return sendBrowserError(response, error, 'Load actions');
  }
});

app.get('/api/admin/activity/stats', ...adminOnly, async (request, response) => {
  try {
    const range: StatsRange = request.query.range === '7d' || request.query.range === '30d' ? request.query.range : '24h';
    return response.status(200).json(await activityStats(range));
  } catch (error) {
    return sendBrowserError(response, error, 'Load activity charts');
  }
});

app.get('/api/admin/db/health', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json(await databaseHealth());
  } catch (error) {
    return sendBrowserError(response, error, 'Load database health');
  }
});

app.post('/api/admin/db/query-stats/reset', ...adminOnly, (_request, response) => {
  resetQueryStats();
  return response.status(200).json({ message: 'Query timings reset.' });
});

app.post('/api/admin/db/queries/:pid/cancel', ...adminOnly, async (request, response) => {
  try {
    const pid = Number(request.params.pid);
    if (!Number.isInteger(pid) || pid <= 0) return response.status(400).json({ message: 'Invalid process id.' });
    const ok = await cancelQuery(pid);
    return ok
      ? response.status(200).json({ message: 'Cancel signal sent.' })
      : response.status(404).json({ message: 'That query is no longer running on this database.' });
  } catch (error) {
    return sendBrowserError(response, error, 'Cancel query');
  }
});

app.get('/api/admin/db/tables', ...adminOnly, async (_request, response) => {
  try {
    return response.status(200).json({ tables: await listTables() });
  } catch (error) {
    return sendBrowserError(response, error, 'Load tables');
  }
});

app.post('/api/admin/db/tables/:table/maintenance', ...adminOnly, async (request, response) => {
  try {
    const table = request.params.table as string;
    if (!(table in TABLES)) return response.status(404).json({ message: 'Unknown table.' });
    const operation = request.body?.operation === 'vacuum' ? 'vacuum' : 'analyze';
    const ms = await maintainTable(table, operation);
    return response.status(200).json({ message: `${operation === 'vacuum' ? 'VACUUM (ANALYZE)' : 'ANALYZE'} finished in ${ms} ms.` });
  } catch (error) {
    return sendBrowserError(response, error, 'Run maintenance');
  }
});

app.get('/api/admin/db/tables/:table', ...adminOnly, async (request, response) => {
  try {
    return response.status(200).json(await listRows(request.params.table as string, parseListQuery(request.query)));
  } catch (error) {
    return sendBrowserError(response, error, 'Load rows');
  }
});

app.get('/api/admin/db/tables/:table/export', ...adminOnly, async (request, response) => {
  try {
    const table = request.params.table as string;
    const { csv, count, meta } = await exportRows(table, parseListQuery(request.query));
    recordActivity({
      action: 'admin.db.export',
      actorId: response.locals.userId as string,
      entityType: table,
      summary: `Exported ${count} ${meta.label} rows as CSV`,
      details: { table, rows: count, search: request.query.search ?? null, filters: request.query.filters ?? null },
      ip: request.ip ?? null,
    });
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${table}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return response.status(200).send(csv);
  } catch (error) {
    return sendBrowserError(response, error, 'Export rows');
  }
});

app.get('/api/admin/db/tables/:table/rows/:pk', ...adminOnly, async (request, response) => {
  try {
    const table = request.params.table as string;
    const pk = request.params.pk as string;
    const result = await getRow(table, pk);
    const activity = await listActivity({ entityType: undefined, entityId: pk, limit: 25 });
    return response.status(200).json({ ...result, activity });
  } catch (error) {
    return sendBrowserError(response, error, 'Load row');
  }
});

app.patch('/api/admin/db/tables/:table/rows/:pk', ...adminOnly, async (request, response) => {
  try {
    response.locals.activityLogged = true; // updateRow logs it with before/after
    const table = request.params.table as string;
    const pk = request.params.pk as string;
    const row = await updateRow(table, pk, request.body?.changes ?? {}, {
      id: response.locals.userId as string,
      ip: request.ip ?? null,
    });
    if (table === 'trips') startTracking(pk); // drop cached live-tracking state for this trip
    return response.status(200).json({ message: 'Saved.', row });
  } catch (error) {
    return sendBrowserError(response, error, 'Save row');
  }
});

app.post('/api/admin/db/tables/:table/rows', ...adminOnly, async (request, response) => {
  try {
    response.locals.activityLogged = true;
    const row = await insertRow(request.params.table as string, request.body?.values ?? {}, {
      id: response.locals.userId as string,
      ip: request.ip ?? null,
    });
    return response.status(201).json({ message: 'Row added.', row });
  } catch (error) {
    return sendBrowserError(response, error, 'Add row');
  }
});

app.delete('/api/admin/db/tables/:table/rows/:pk', ...adminOnly, async (request, response) => {
  try {
    response.locals.activityLogged = true;
    const table = request.params.table as string;
    const pk = request.params.pk as string;
    await deleteRow(table, pk, { id: response.locals.userId as string, ip: request.ip ?? null });
    if (table === 'trips') startTracking(pk);
    return response.status(200).json({ message: 'Row deleted.' });
  } catch (error) {
    return sendBrowserError(response, error, 'Delete row');
  }
});

// Wallet (admin): totals, recent transactions, and employer commute credit.
app.get('/api/admin/wallet', ...adminOnly, async (_request, response) => {
  try {
    const [summary, transactions] = await Promise.all([walletSummary(), recentTransactions(30)]);
    return response.status(200).json({ currency: CURRENCY, summary, transactions });
  } catch (error) {
    console.error('Admin wallet error:', error);
    return response.status(500).json({ message: 'Unable to load wallet data.' });
  }
});

app.post('/api/admin/wallet/credit', ...adminOnly, async (request, response) => {
  try {
    const { userIds, all, amountCents, note } = request.body ?? {};
    if (all !== true && (!Array.isArray(userIds) || userIds.length === 0 || !userIds.every(isUuid))) {
      return response.status(400).json({ message: 'Choose employees (userIds) or all: true.' });
    }
    if (note !== undefined && (typeof note !== 'string' || note.length > 120)) {
      return response.status(400).json({ message: 'note must be text under 120 characters.' });
    }
    const result = await employerCredit(
      response.locals.userId as string,
      all === true ? { all: true } : { userIds },
      amountCents,
      typeof note === 'string' ? note.trim() : '',
    );
    if (!result.ok) {
      return response.status(400).json({
        message: result.reason === 'no_users' ? 'No matching employees.' : `Amount must be ${CURRENCY} 0.01 to 100,000.`,
      });
    }
    return response.status(201).json({ message: `Credited ${result.credited} employee(s).`, credited: result.credited });
  } catch (error) {
    console.error('Admin credit error:', error);
    return response.status(500).json({ message: 'Unable to credit wallets.' });
  }
});

// --- Module 3: carbon ---

// The signed-in employee's CO2e: their footprint (share of each trip),
// what driving alone would have emitted, and the difference.
app.get('/api/carbon/summary', requireAuth, async (_request, response) => {
  try {
    return response.status(200).json(await userCarbonSummary(response.locals.userId as string));
  } catch (error) {
    console.error('Carbon summary error:', error);
    return response.status(500).json({ message: 'Unable to load your CO2 impact.' });
  }
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Company carbon for a date range (?from=YYYY-MM-DD&to=YYYY-MM-DD, both
// days included, company time zone); default: the last 6 months.
app.get('/api/admin/carbon', ...adminOnly, async (request, response) => {
  try {
    const { from, to } = request.query;
    let range;
    if (from !== undefined || to !== undefined) {
      if (typeof from !== 'string' || typeof to !== 'string' || !DAY.test(from) || !DAY.test(to) || from > to) {
        return response.status(400).json({ message: 'Use from=YYYY-MM-DD&to=YYYY-MM-DD with from <= to.' });
      }
      range = await localDateRange(from, to);
    } else {
      range = await recentMonthsRange(6);
    }
    const [summary, factors, year] = await Promise.all([companyCarbonSummary(range), listFactors(), currentReportYear()]);
    return response.status(200).json({ ...summary, factors, currentYear: year });
  } catch (error) {
    console.error('Admin carbon error:', error);
    return response.status(500).json({ message: 'Unable to load carbon data.' });
  }
});

// Re-runs the CO2e of completed trips (after a factor or a vehicle's fuel
// was corrected). Optional { from, to } (YYYY-MM-DD); default: all trips.
app.post('/api/admin/carbon/recalculate', ...adminOnly, async (request, response) => {
  try {
    const { from, to } = request.body ?? {};
    let range: { from?: Date; to?: Date } = {};
    if (from !== undefined || to !== undefined) {
      if (typeof from !== 'string' || typeof to !== 'string' || !DAY.test(from) || !DAY.test(to) || from > to) {
        return response.status(400).json({ message: 'Use from and to as YYYY-MM-DD with from <= to.' });
      }
      range = await localDateRange(from, to);
    }
    const result = await recalculateCarbon(range);
    return response.status(200).json({ message: `Recalculated ${result.trips} trip(s).`, ...result });
  } catch (error) {
    console.error('Carbon recalculation error:', error);
    return response.status(500).json({ message: 'Unable to recalculate.' });
  }
});

// GRI 305-3 / Scope 3 Category 7 report for a reporting year:
// ?year=2026[&company=...]; .json (preview), .csv and .pdf.
async function griParams(request: express.Request): Promise<{ year: number; company: string | null } | string> {
  const { year, company } = request.query;
  const y = year === undefined ? await currentReportYear() : Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return 'year must be a year such as 2026.';
  if (company !== undefined && (typeof company !== 'string' || company.length > 100)) {
    return 'company must be text under 100 characters.';
  }
  return { year: y, company: typeof company === 'string' && company.trim() ? company.trim() : null };
}

app.get('/api/admin/carbon/gri.:format', ...adminOnly, async (request, response) => {
  try {
    const format = request.params.format as string;
    if (!['json', 'csv', 'pdf'].includes(format)) return response.status(404).json({ message: 'Use .json, .csv or .pdf.' });
    const params = await griParams(request);
    if (typeof params === 'string') return response.status(400).json({ message: params });
    const report = await buildGriReport(params.year, params.company);
    if (format === 'json') return response.status(200).json(report);

    recordActivity({
      action: 'admin.carbon_export',
      actorId: response.locals.userId as string,
      actorRole: 'admin',
      entityType: 'report',
      entityId: `gri-305-3-${params.year}`,
      summary: `Downloaded the GRI 305-3 ${format.toUpperCase()} for ${params.year}${params.company ? ` (${params.company})` : ''}`,
      details: { year: params.year, company: params.company, format, trips: report.total.trips },
      ip: request.ip ?? null,
    });
    const name = `greenpath-gri-305-3-scope3-cat7-${params.year}${params.company ? `-${params.company.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}` : ''}`;
    if (format === 'csv') {
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return response.status(200).send(griCsv(report));
    }
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
    return response.status(200).send(griPdf(report));
  } catch (error) {
    console.error('GRI export error:', error);
    return response.status(500).json({ message: 'Unable to build the GRI report.' });
  }
});

// Manual retry of fare settlement for a completed trip (normally automatic).
app.post('/api/admin/trips/:id/settle', ...adminOnly, async (request, response) => {
  try {
    const tripId = request.params.id as string;
    if (!isUuid(tripId)) return response.status(404).json({ message: 'That trip does not exist.' });
    const result = await settleTripFares(tripId);
    if (!result.ok) {
      return result.reason === 'not_found'
        ? response.status(404).json({ message: 'That trip does not exist.' })
        : response.status(409).json({ message: 'Only a completed trip can be settled.' });
    }
    return response.status(200).json({ alreadySettled: result.alreadySettled, fare: result.fare });
  } catch (error) {
    console.error('Admin settle error:', error);
    return response.status(500).json({ message: 'Unable to settle fares.' });
  }
});

// One HTTP server for both the REST API and the WebSocket endpoint (/ws),
// so the app only needs one host:port.
const httpServer = createServer(app);
attachRealtime(httpServer);

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`ECO COMMUTE backend running on port ${port} (WebSocket at /ws)`);
  // Module 4: open the SMTP pool now so the first OTP email is fast.
  void warmUpMailer();
});

// Module 3 safety net: settle any completed trip whose fares weren't
// charged (e.g. the server stopped mid-completion). At start-up, then
// every 5 minutes.
const sweepFares = () =>
  settleUnsettledTrips()
    .then((count) => count && console.log(`Settled fares for ${count} completed trip(s).`))
    .catch((error) => console.error('Fare sweep failed:', error));
sweepFares();
setInterval(sweepFares, 5 * 60 * 1000).unref();

// Module 3 carbon: CO2e for every completed trip that has none yet (trips
// completed before this feature = the back-fill, or a failed calculation).
// At start-up, then every 5 minutes.
const sweepCarbon = () =>
  recordMissingTripCarbon()
    .then((count) => count && console.log(`Recorded CO2e for ${count} completed trip(s).`))
    .catch((error) => console.error('Carbon sweep failed:', error));
sweepCarbon();
setInterval(sweepCarbon, 5 * 60 * 1000).unref();

// Module 4: stall / trip-end companion sweep (signal lost, overdue,
// auto-complete after arrival), every SAFETY_SWEEP_SECONDS (default 15).
let monitorRunning = false;
const sweepSeconds = Number(process.env.SAFETY_SWEEP_SECONDS) > 0 ? Number(process.env.SAFETY_SWEEP_SECONDS) : 15;
setInterval(() => {
  if (monitorRunning) return;
  monitorRunning = true;
  runMonitorSweep()
    .then((s) => {
      if (s.signalLost || s.overdue || s.autoCompleted) log('info', 'safety_sweep', s);
    })
    .catch((error) => log('error', 'safety_sweep_failed', { error: String(error) }))
    .finally(() => {
      monitorRunning = false;
    });
}, sweepSeconds * 1000).unref();

// Module 4: location data retention. GPS pings of trips that finished more
// than SAFETY_LOCATION_RETENTION_DAYS ago are deleted, at start-up and
// every 6 hours.
const purgeLocations = () =>
  purgeOldLocations()
    .then((count) => {
      if (!count) return;
      log('info', 'location_retention_purge', { deleted: count, days: retentionDaysFromEnv() });
      recordActivity({
        action: 'system.location_purge',
        entityType: 'trip_locations',
        summary: `Deleted ${count} GPS pings older than ${retentionDaysFromEnv()} days (retention)`,
        details: { deleted: count, days: retentionDaysFromEnv() },
      });
    })
    .catch((error) => log('error', 'location_retention_failed', { error: String(error) }));
purgeLocations();
setInterval(purgeLocations, 6 * 60 * 60 * 1000).unref();

// Admin monitoring: a database-size snapshot every hour (for the chart),
// and activity-log retention (ACTIVITY_RETENTION_DAYS, default 180) daily.
const snapshot = () => takeSizeSnapshot().catch((error) => log('error', 'db_snapshot_failed', { error: String(error) }));
snapshot();
setInterval(snapshot, 60 * 60 * 1000).unref();
const purgeActivity = () =>
  purgeOldActivity()
    .then((count) => count && log('info', 'activity_retention_purge', { deleted: count }))
    .catch((error) => log('error', 'activity_retention_failed', { error: String(error) }));
purgeActivity();
setInterval(purgeActivity, 24 * 60 * 60 * 1000).unref();

