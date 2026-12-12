import type { Request, Response, NextFunction } from 'express';
import { pool } from '../db/client.js';

// Must run after requireAuth (needs response.locals.userId already set).
// Looks the user's role up fresh from the database on every call, rather
// than trusting a role embedded in the JWT — the token only ever carries
// the user id (see auth/jwt.ts), so a role change takes effect on the
// user's very next request instead of only after they log in again.
export function requireRole(...allowedRoles: Array<'rider' | 'driver' | 'admin'>) {
  return async (request: Request, response: Response, next: NextFunction) => {
    const userId = response.locals.userId as string | undefined;

    if (!userId) {
      // Defensive: should be unreachable if requireAuth ran first.
      return response.status(401).json({ message: 'Authentication required.' });
    }

    try {
      const result = await pool.query<{ role: string }>(
        'SELECT role FROM users WHERE id = $1',
        [userId],
      );

      const role = result.rows[0]?.role;

      if (!role || !allowedRoles.includes(role as 'rider' | 'driver' | 'admin')) {
        return response.status(403).json({
          message: `This action requires one of these roles: ${allowedRoles.join(', ')}.`,
        });
      }

      response.locals.role = role;
      next();
    } catch (error) {
      console.error('Role check failed:', error);
      return response.status(500).json({ message: 'Unable to verify permissions.' });
    }
  };
}
