import bcrypt from 'bcryptjs';
import type { AuthProvider } from '@nitro-clash/shared';
import { getDb } from '../db/connection';
import { config } from '../config';
import { ApiError, isValidEmail, isValidPassword, randomGuestName, sanitizeDisplayName } from '../util/validation';
import { createPlayer, getPlayerRow, type PlayerRow } from './PlayerService';

// ---- Google token verification (pluggable; real google-auth-library wired in
// production, a mock injected in tests — real OAuth round-trip is HUMAN-only). ----

export interface GoogleIdentity {
  sub: string;
  email: string | null;
}
export interface GoogleVerifier {
  verify(idToken: string): Promise<GoogleIdentity>;
}

let googleVerifier: GoogleVerifier | null = null;
export function setGoogleVerifier(v: GoogleVerifier | null): void {
  googleVerifier = v;
}

// ---- Flows ----

export async function registerGuest(): Promise<PlayerRow> {
  return createPlayer({ authProvider: 'guest', displayName: randomGuestName() });
}

export async function registerEmail(
  email: string,
  password: string,
  displayName?: string,
): Promise<PlayerRow> {
  if (!isValidEmail(email)) throw new ApiError(400, 'Invalid email');
  if (!isValidPassword(password)) throw new ApiError(400, 'Password must be at least 8 characters');

  const existing = await getDb().selectFrom('players').select('id').where('email', '=', email).executeTakeFirst();
  if (existing) throw new ApiError(409, 'Email already registered');

  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  const name = displayName ? sanitizeDisplayName(displayName) || randomGuestName() : randomGuestName();
  return createPlayer({ authProvider: 'email', displayName: name, email, passwordHash });
}

export async function login(email: string, password: string): Promise<PlayerRow> {
  const row = await getDb().selectFrom('players').selectAll().where('email', '=', email).executeTakeFirst();
  // Constant-ish response: always run a compare to avoid user-enumeration timing.
  const hash = row?.password_hash ?? '$2a$12$0000000000000000000000000000000000000000000000000000';
  const ok = await bcrypt.compare(password, hash);
  if (!row || !row.password_hash || !ok) throw new ApiError(401, 'Invalid credentials');
  return row;
}

/** Upgrade a guest account to email/password without losing progress. */
export async function linkEmail(playerId: string, email: string, password: string): Promise<PlayerRow> {
  if (!isValidEmail(email)) throw new ApiError(400, 'Invalid email');
  if (!isValidPassword(password)) throw new ApiError(400, 'Password must be at least 8 characters');

  const player = await getPlayerRow(playerId);
  if (player.auth_provider !== 'guest') throw new ApiError(400, 'Account is already linked');

  const taken = await getDb().selectFrom('players').select('id').where('email', '=', email).executeTakeFirst();
  if (taken) throw new ApiError(409, 'Email already registered');

  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  const updated = await getDb()
    .updateTable('players')
    .set({ auth_provider: 'email' as AuthProvider, email, password_hash: passwordHash, updated_at: new Date() })
    .where('id', '=', playerId)
    .returningAll()
    .executeTakeFirstOrThrow();
  return updated;
}

export async function googleAuth(idToken: string): Promise<PlayerRow> {
  if (!googleVerifier) throw new ApiError(501, 'Google auth not configured');
  const identity = await googleVerifier.verify(idToken);

  const existing = await getDb().selectFrom('players').selectAll().where('google_sub', '=', identity.sub).executeTakeFirst();
  if (existing) return existing;

  return createPlayer({
    authProvider: 'google',
    displayName: randomGuestName(),
    email: identity.email,
    googleSub: identity.sub,
  });
}
