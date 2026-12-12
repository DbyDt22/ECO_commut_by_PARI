// Module 4: per-user safety preferences (the proposal's
// safety_preferences table) and women-only ride access.
//
// Women-only access is confirmed by a company admin, not self-declared:
//   none/rejected --request--> pending --admin approve--> approved
//                                      --admin reject---> rejected
//   approved --admin revoke--> rejected;  pending --withdraw--> none
// Only 'approved' users may offer or book women-only trips, and only they
// see women-only trips in search and matching.
import type { PoolClient } from 'pg';
import { pool } from '../db/client.js';

export type WomenOnlyStatus = 'none' | 'pending' | 'approved' | 'rejected';

export type SafetyPreferences = {
  womenOnlyStatus: WomenOnlyStatus;
  womenOnlyRequestedAt: Date | null;
  womenOnlyDecidedAt: Date | null;
  preferWomenOnly: boolean;
  shareTripsWithContacts: boolean;
};

type PrefRow = {
  women_only_status: WomenOnlyStatus;
  women_only_requested_at: Date | null;
  women_only_decided_at: Date | null;
  prefer_women_only: boolean;
  share_trips_with_contacts: boolean;
};

const DEFAULTS: SafetyPreferences = {
  womenOnlyStatus: 'none',
  womenOnlyRequestedAt: null,
  womenOnlyDecidedAt: null,
  preferWomenOnly: false,
  shareTripsWithContacts: false,
};

function toPrefs(row: PrefRow | undefined): SafetyPreferences {
  if (!row) return { ...DEFAULTS };
  return {
    womenOnlyStatus: row.women_only_status,
    womenOnlyRequestedAt: row.women_only_requested_at,
    womenOnlyDecidedAt: row.women_only_decided_at,
    preferWomenOnly: row.women_only_status === 'approved' && row.prefer_women_only,
    shareTripsWithContacts: row.share_trips_with_contacts,
  };
}

type Db = Pick<PoolClient, 'query'>;

export async function getSafetyPreferences(userId: string, db: Db = pool): Promise<SafetyPreferences> {
  const result = await db.query<PrefRow>(
    `SELECT women_only_status, women_only_requested_at, women_only_decided_at,
            prefer_women_only, share_trips_with_contacts
     FROM safety_preferences WHERE user_id = $1`,
    [userId],
  );
  return toPrefs(result.rows[0]);
}

export async function isWomenOnlyApproved(userId: string, db: Db = pool): Promise<boolean> {
  return (await getSafetyPreferences(userId, db)).womenOnlyStatus === 'approved';
}

export type UpdatePrefsResult =
  | { ok: true; preferences: SafetyPreferences }
  | { ok: false; reason: 'not_approved' };

export async function updateSafetyPreferences(
  userId: string,
  changes: { preferWomenOnly?: boolean; shareTripsWithContacts?: boolean },
): Promise<UpdatePrefsResult> {
  if (changes.preferWomenOnly === true && !(await isWomenOnlyApproved(userId))) {
    return { ok: false, reason: 'not_approved' };
  }
  await pool.query(
    `INSERT INTO safety_preferences (user_id, prefer_women_only, share_trips_with_contacts)
     VALUES ($1, coalesce($2, false), coalesce($3, false))
     ON CONFLICT (user_id) DO UPDATE SET
       prefer_women_only = coalesce($2, safety_preferences.prefer_women_only),
       share_trips_with_contacts = coalesce($3, safety_preferences.share_trips_with_contacts),
       updated_at = now()`,
    [userId, changes.preferWomenOnly ?? null, changes.shareTripsWithContacts ?? null],
  );
  return { ok: true, preferences: await getSafetyPreferences(userId) };
}

export type WomenOnlyRequestResult =
  | { ok: true; preferences: SafetyPreferences }
  | { ok: false; reason: 'already_approved' | 'already_pending' | 'not_pending' };

// The employee asks for access (or withdraws a pending request).
export async function requestWomenOnly(userId: string, action: 'request' | 'withdraw'): Promise<WomenOnlyRequestResult> {
  const current = await getSafetyPreferences(userId);
  if (action === 'request') {
    if (current.womenOnlyStatus === 'approved') return { ok: false, reason: 'already_approved' };
    if (current.womenOnlyStatus === 'pending') return { ok: false, reason: 'already_pending' };
    await pool.query(
      `INSERT INTO safety_preferences (user_id, women_only_status, women_only_requested_at)
       VALUES ($1, 'pending', now())
       ON CONFLICT (user_id) DO UPDATE SET
         women_only_status = 'pending', women_only_requested_at = now(),
         women_only_decided_at = NULL, women_only_decided_by = NULL, updated_at = now()`,
      [userId],
    );
  } else {
    if (current.womenOnlyStatus !== 'pending') return { ok: false, reason: 'not_pending' };
    await pool.query(
      `UPDATE safety_preferences SET women_only_status = 'none', women_only_requested_at = NULL, updated_at = now()
       WHERE user_id = $1 AND women_only_status = 'pending'`,
      [userId],
    );
  }
  return { ok: true, preferences: await getSafetyPreferences(userId) };
}

export type DecideResult =
  | { ok: true; status: WomenOnlyStatus }
  | { ok: false; reason: 'user_not_found' | 'invalid_transition' };

// Admin decision. approve/reject apply to a pending request; revoke takes
// access away from an approved user (also turns off prefer_women_only).
export async function decideWomenOnly(
  adminId: string,
  userId: string,
  decision: 'approve' | 'reject' | 'revoke',
): Promise<DecideResult> {
  const user = await pool.query('SELECT 1 FROM users WHERE id = $1', [userId]);
  if (user.rowCount === 0) return { ok: false, reason: 'user_not_found' };

  const from = decision === 'revoke' ? ['approved'] : ['pending'];
  const to: WomenOnlyStatus = decision === 'approve' ? 'approved' : 'rejected';
  const updated = await pool.query(
    `UPDATE safety_preferences SET
       women_only_status = $3, women_only_decided_at = now(), women_only_decided_by = $2,
       prefer_women_only = CASE WHEN $3 = 'approved' THEN prefer_women_only ELSE false END,
       updated_at = now()
     WHERE user_id = $1 AND women_only_status = ANY($4::text[])`,
    [userId, adminId, to, from],
  );
  if ((updated.rowCount ?? 0) === 0) return { ok: false, reason: 'invalid_transition' };
  return { ok: true, status: to };
}

// Users (among the given ids) who asked to share their trips.
export async function usersSharingTrips(userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const result = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM safety_preferences
     WHERE user_id = ANY($1::uuid[]) AND share_trips_with_contacts`,
    [userIds],
  );
  return result.rows.map((row) => row.user_id);
}
