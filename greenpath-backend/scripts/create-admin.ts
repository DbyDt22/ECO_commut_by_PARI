// Creates one administrator account, for setting up a fresh deployment.
//
//   npx tsx scripts/create-admin.ts you@company.com "Your Name"
//
// Unlike seed-demo.ts this adds no trips, vehicles or demo users - just the
// single account needed to sign in to the dashboard for the first time.
//
// The password is generated here and printed once. It is never written to a
// file or committed. Change it after the first sign-in.
//
// The account is created with email_verified = true, because registration
// OTP mail cannot be received before SMTP is configured, and an unverified
// admin cannot sign in.
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../src/db/client.js';

const email = process.argv[2];
const fullName = process.argv[3] ?? 'Administrator';

if (!email || !email.includes('@')) {
  console.error('usage: tsx scripts/create-admin.ts <email> ["Full Name"]');
  process.exit(1);
}

// 24 bytes of base64url: ~144 bits of entropy, no characters that need
// shell quoting or that are easy to confuse when typed by hand.
function generatePassword(): string {
  return randomBytes(24).toString('base64url');
}

async function main(): Promise<void> {
  const existing = await pool.query<{ id: string; role: string }>(
    'SELECT id, role FROM users WHERE email = $1',
    [email],
  );

  if (existing.rowCount) {
    const { id, role } = existing.rows[0];
    if (role === 'admin') {
      console.log(`${email} already exists and is already an admin (id ${id}). Nothing to do.`);
      return;
    }
    // Promoting is reversible and loses nothing; creating a duplicate is not
    // possible anyway, since email is UNIQUE.
    await pool.query("UPDATE users SET role = 'admin', email_verified = true WHERE id = $1", [id]);
    console.log(`${email} existed with role '${role}' and has been promoted to admin.`);
    console.log('Its existing password is unchanged.');
    return;
  }

  const password = generatePassword();
  const id = randomUUID();
  // Same cost factor the login path uses, so sign-in timing is consistent.
  const passwordHash = await bcrypt.hash(password, 12);

  await pool.query(
    `INSERT INTO users (id, full_name, email, password_hash, email_verified, role)
     VALUES ($1, $2, $3, $4, true, 'admin')`,
    [id, fullName, email, passwordHash],
  );

  console.log('Administrator created.\n');
  console.log(`  email:    ${email}`);
  console.log(`  password: ${password}`);
  console.log(`  id:       ${id}\n`);
  console.log('This password is shown once and is not stored anywhere else.');
  console.log('Sign in to the dashboard and change it.');
}

main()
  .catch((error) => {
    console.error('Failed to create the administrator:', error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
