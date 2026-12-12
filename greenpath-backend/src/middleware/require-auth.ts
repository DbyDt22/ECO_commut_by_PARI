import type { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../auth/jwt.js';

// Gatekeeper for protected routes. Reads the Authorization header,
// verifies the token, and stashes the user id on res.locals so the
// route handler can use it. Rejects with 401 if anything is wrong.
export function requireAuth(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const header = request.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return response.status(401).json({
      message: 'Authentication required.',
    });
  }

  const token = header.slice('Bearer '.length).trim();

  try {
    response.locals.userId = verifyToken(token);
    next();
  } catch {
    return response.status(401).json({
      message: 'Invalid or expired session.',
    });
  }
}