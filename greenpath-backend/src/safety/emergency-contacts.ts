// Module 4: the people to notify when a user's SOS fires.
import { randomUUID } from 'node:crypto';
import { pool } from '../db/client.js';

export const MAX_CONTACTS_PER_USER = 3;

export type EmergencyContact = {
  id: string;
  name: string;
  phone: string;
  email: string;
  createdAt: Date;
};

type ContactRow = { id: string; name: string; phone: string; email: string; created_at: Date };

function toContact(row: ContactRow): EmergencyContact {
  return { id: row.id, name: row.name, phone: row.phone, email: row.email, createdAt: row.created_at };
}

export async function listContacts(userId: string): Promise<EmergencyContact[]> {
  const result = await pool.query<ContactRow>(
    `SELECT id, name, phone, email, created_at FROM emergency_contacts
     WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId],
  );
  return result.rows.map(toContact);
}

export type AddContactResult =
  | { ok: true; contact: EmergencyContact }
  | { ok: false; reason: 'limit_reached' };

export async function addContact(
  userId: string,
  input: { name: string; phone: string; email: string },
): Promise<AddContactResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the user's row so two simultaneous adds can't both pass the
    // count check and end up with 4 contacts.
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const count = await client.query<{ count: string }>(
      'SELECT count(*) FROM emergency_contacts WHERE user_id = $1',
      [userId],
    );
    if (Number(count.rows[0].count) >= MAX_CONTACTS_PER_USER) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'limit_reached' };
    }
    const inserted = await client.query<ContactRow>(
      `INSERT INTO emergency_contacts (id, user_id, name, phone, email)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, phone, email, created_at`,
      [randomUUID(), userId, input.name, input.phone, input.email],
    );
    await client.query('COMMIT');
    return { ok: true, contact: toContact(inserted.rows[0]) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Only deletes the caller's own contact (user_id in the WHERE clause).
export async function deleteContact(userId: string, contactId: string): Promise<boolean> {
  const result = await pool.query('DELETE FROM emergency_contacts WHERE id = $1 AND user_id = $2', [
    contactId,
    userId,
  ]);
  return (result.rowCount ?? 0) > 0;
}

// Contacts of several users at once — used by auto-SOS, which notifies the
// contacts of everyone on board.
export async function contactsForUsers(
  userIds: string[],
): Promise<Array<EmergencyContact & { userId: string; userName: string }>> {
  if (userIds.length === 0) return [];
  const result = await pool.query<ContactRow & { user_id: string; full_name: string }>(
    `SELECT emergency_contacts.id, emergency_contacts.name, emergency_contacts.phone,
            emergency_contacts.email, emergency_contacts.created_at,
            emergency_contacts.user_id, users.full_name
     FROM emergency_contacts
     JOIN users ON users.id = emergency_contacts.user_id
     WHERE emergency_contacts.user_id = ANY($1::uuid[])`,
    [userIds],
  );
  return result.rows.map((row) => ({ ...toContact(row), userId: row.user_id, userName: row.full_name }));
}
