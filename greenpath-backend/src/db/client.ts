import { Pool } from 'pg';
import 'dotenv/config';

// One shared connection pool for the whole app.
// Opening a new client per request would exhaust Postgres quickly;
// a pool reuses a small set of connections.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    'DATABASE_URL is not set. Copy .env.example to .env and fill it in.',
  );
}

// Managed Postgres (Neon, Render) only accepts TLS connections; a local
// server usually offers none, so this is opt-in via DATABASE_SSL=true.
// Neon presents a valid public certificate, so we verify the chain rather
// than blindly trusting it — set DATABASE_SSL_INSECURE=true only for a
// provider using a self-signed certificate.
const ssl =
  process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: process.env.DATABASE_SSL_INSECURE !== 'true' }
    : undefined;

export const pool = new Pool({
  connectionString,
  ssl,
  // Neon's free compute scales to zero after ~5 minutes with no queries, and
  // every open connection counts against a small ceiling. Retiring idle
  // clients keeps us well inside it; the connection timeout stops requests
  // hanging for ever while a suspended compute wakes up (~1s, but be safe).
  max: Number(process.env.DATABASE_POOL_MAX) || 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000,
});

// A dropped connection to a sleeping/restarting compute arrives as an error
// event on an idle client. Without a listener Node treats it as unhandled
// and exits, which would turn a routine Neon suspend into a crash loop.
pool.on('error', (error) => {
  console.error('Idle database client error (pool will reconnect):', error.message);
});