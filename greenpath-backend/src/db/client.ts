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

export const pool = new Pool({ connectionString });