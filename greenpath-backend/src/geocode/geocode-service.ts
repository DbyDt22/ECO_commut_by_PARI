import { pool } from '../db/client.js';
import { getProvider, GeocodingResult } from './provider.js';

function forwardCacheKey(query: string): string {
  return query.trim().toLowerCase();
}

function reverseCacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

const CACHE_TTL_HOURS = 72;

async function getCached(kind: string, queryKey: string): Promise<GeocodingResult[] | null> {
  const result = await pool.query<{ results: GeocodingResult[] }>(
    `SELECT results FROM geocode_cache
     WHERE kind = $1 AND query_key = $2
       AND created_at > now() - interval '${CACHE_TTL_HOURS} hours'`,
    [kind, queryKey],
  );

  return result.rows[0]?.results ?? null;
}

async function setCache(kind: string, queryKey: string, results: GeocodingResult[]): Promise<void> {
  await pool.query(
    `INSERT INTO geocode_cache (kind, query_key, results)
     VALUES ($1, $2, $3)
     ON CONFLICT (kind, query_key) DO UPDATE
       SET results = $3, created_at = now()`,
    [kind, queryKey, JSON.stringify(results)],
  );
}

export async function forwardGeocode(query: string): Promise<GeocodingResult[]> {
  const key = forwardCacheKey(query);
  if (key.length < 2) return [];

  const cached = await getCached('forward', key);
  if (cached !== null) return cached;

  const provider = getProvider();
  const results = await provider.forward(query);

  await setCache('forward', key, results).catch((err) => {
    console.error('geocode cache write error:', err);
  });

  return results;
}

export async function reverseGeocode(lat: number, lng: number): Promise<GeocodingResult[]> {
  const key = reverseCacheKey(lat, lng);

  const cached = await getCached('reverse', key);
  if (cached !== null) return cached;

  const provider = getProvider();
  const results = await provider.reverse(lat, lng);

  await setCache('reverse', key, results).catch((err) => {
    console.error('geocode cache write error:', err);
  });

  return results;
}
