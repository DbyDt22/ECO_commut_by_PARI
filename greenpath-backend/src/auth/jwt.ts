import jwt from 'jsonwebtoken';

// How long a login stays valid before the user must sign in again.
const TOKEN_TTL = '7d';

function getSecret(): string {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    throw new Error(
      'JWT_SECRET is not set. Add it to .env (any long random string).',
    );
  }

  return secret;
}

// Creates a signed token that carries the user id in its `sub` claim.
// The token is signed, not encrypted: its contents are readable by
// anyone, so it holds only the id — never a password or anything secret.
export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, getSecret(), { expiresIn: TOKEN_TTL });
}

// Verifies a token's signature and expiry, and returns the user id.
// Throws if the token is missing, altered, or expired.
export function verifyToken(token: string): string {
  const payload = jwt.verify(token, getSecret());

  if (typeof payload === 'string' || typeof payload.sub !== 'string') {
    throw new Error('Token is malformed.');
  }

  return payload.sub;
}