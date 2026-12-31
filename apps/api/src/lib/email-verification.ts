import crypto from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db.js';
import { emailVerificationTokens, users } from '../schema.js';
import { activateReservedPlatformTrial } from './core-suite-trial.js';

export const EMAIL_VERIFICATION_TTL_HOURS = 24;

function hashVerificationToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function fingerprintEmail(email: string): string {
  return crypto.createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
}

export async function issueEmailVerificationToken(
  userId: string,
  requestedIp: string | null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = await db.transaction(async tx => {
    const lockedUser = await tx.execute(sql<{
      email: string;
      status: string;
    }>`SELECT email,status FROM users WHERE id = ${userId} FOR UPDATE`);
    const user = lockedUser.rows[0] as { email: string; status: string } | undefined;
    if (!user || user.status !== 'active') throw new Error('Active user is required for email verification');
    await tx.update(emailVerificationTokens).set({ usedAt: new Date() }).where(and(
      eq(emailVerificationTokens.userId, userId),
      isNull(emailVerificationTokens.usedAt),
    ));
    const [inserted] = await tx.insert(emailVerificationTokens).values({
      userId,
      tokenHash: hashVerificationToken(token),
      emailFingerprint: fingerprintEmail(user.email),
      expiresAt: sql`NOW() + (${EMAIL_VERIFICATION_TTL_HOURS} * INTERVAL '1 hour')`,
      requestedIp,
    }).returning({ expiresAt: emailVerificationTokens.expiresAt });
    return inserted!.expiresAt;
  });

  return { token, expiresAt };
}

export async function confirmEmailVerificationToken(token: string): Promise<{
  userId: string;
  email: string;
  verifiedAt: Date;
  trialActivated: boolean;
} | null> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) return null;
  const tokenHash = hashVerificationToken(token);

  return db.transaction(async tx => {
    // Discover the owning row without locking the token. Both issuance
    // and confirmation must acquire the user lock before any token locks.
    // Otherwise a resend and click on the previous link can deadlock.
    const candidateResult = await tx.execute(sql<{ user_id: string }>
      `SELECT user_id FROM email_verification_tokens
        WHERE token_hash = ${tokenHash}
          AND used_at IS NULL AND expires_at > clock_timestamp()`);
    const candidate = candidateResult.rows[0] as { user_id: string } | undefined;
    if (!candidate) return null;

    const lockedUser = await tx.execute(sql<{
      id: string;
      email: string;
      status: string;
    }>`SELECT id,email,status FROM users WHERE id = ${candidate.user_id} FOR UPDATE`);
    const currentUser = lockedUser.rows[0] as { id: string; email: string; status: string } | undefined;
    // Recheck the exact same token after acquiring the owner lock: it may
    // have been consumed, superseded, expired or removed meanwhile.
    const lockedVerification = await tx.execute(sql<{
      id: string;
      user_id: string;
      email_fingerprint: string;
    }>`SELECT id,user_id,email_fingerprint
        FROM email_verification_tokens
        WHERE token_hash = ${tokenHash}
          AND user_id = ${candidate.user_id}
          AND used_at IS NULL
          AND expires_at > clock_timestamp()
        FOR UPDATE`);
    const verification = lockedVerification.rows[0] as {
      id: string;
      user_id: string;
      email_fingerprint: string;
    } | undefined;
    if (!verification) return null;

    if (
      !currentUser
      || currentUser.status !== 'active'
      || fingerprintEmail(currentUser.email) !== verification.email_fingerprint
    ) {
      await tx.update(emailVerificationTokens).set({ usedAt: sql`NOW()` })
        .where(eq(emailVerificationTokens.id, verification.id));
      return null;
    }

    const [user] = await tx.update(users).set({
      emailVerifiedAt: sql`NOW()`,
      updatedAt: sql`NOW()`,
    }).where(eq(users.id, currentUser.id))
      .returning({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt });
    if (!user?.emailVerifiedAt) return null;

    // A successful proof invalidates every other outstanding link for this
    // account. The consumed row remains auditable but can never be replayed.
    await tx.update(emailVerificationTokens).set({ usedAt: sql`NOW()` }).where(and(
      eq(emailVerificationTokens.userId, user.id),
      isNull(emailVerificationTokens.usedAt),
    ));
    const trialActivated = await activateReservedPlatformTrial(tx, user.id, user.email);
    return { userId: user.id, email: user.email, verifiedAt: user.emailVerifiedAt, trialActivated };
  });
}

export async function invalidateEmailVerificationTokens(userId: string): Promise<void> {
  await db.update(emailVerificationTokens).set({ usedAt: new Date() }).where(and(
    eq(emailVerificationTokens.userId, userId),
    isNull(emailVerificationTokens.usedAt),
  ));
}
