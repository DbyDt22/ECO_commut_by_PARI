import type { Request, Response, NextFunction } from 'express';
import { pool } from '../db/client.js';

// Module 4: corporate email verification gates ride sharing. Only
// employees who confirmed their work email with the OTP code may offer
// seats (register a vehicle, publish a trip) or book one. Everything else
// (browsing, profile, SOS, emergency contacts) stays open, so an
// unverified user is never locked out of safety features.
//
// Must run after requireAuth. Reads the flag fresh from the DB, so
// verifying takes effect on the very next request.
export function requireVerified(request: Request, response: Response, next: NextFunction) {
  const userId = response.locals.userId as string | undefined;
  if (!userId) {
    return response.status(401).json({ message: 'Authentication required.' });
  }

  pool
    .query<{ email_verified: boolean; email: string }>('SELECT email_verified, email FROM users WHERE id = $1', [userId])
    .then((result) => {
      const row = result.rows[0];
      if (!row) return response.status(401).json({ message: 'Authentication required.' });
      if (!row.email_verified) {
        return response.status(403).json({
          message: 'Verify your work email before offering or booking rides.',
          code: 'email_not_verified',
          email: row.email,
        });
      }
      next();
    })
    .catch((error) => {
      console.error('Verification check failed:', error);
      response.status(500).json({ message: 'Unable to check your verification status.' });
    });
}

// Optional company-domain allowlist for sign-up, e.g.
//   CORPORATE_EMAIL_DOMAINS=company.lk,company.com
// Empty/unset = any email domain may register (useful for development).
export function corporateDomains(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.CORPORATE_EMAIL_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

export function isCorporateEmail(email: string, domains: string[] = corporateDomains()): boolean {
  if (domains.length === 0) return true;
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  return domains.includes(domain);
}
