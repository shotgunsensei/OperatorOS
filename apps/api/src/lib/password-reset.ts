import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db.js';
import { passwordResetTokens, users } from '../schema.js';
import { hashPassword } from './auth.js';

const TOKEN_SHAPE = /^[0-9a-f]{64}$/;
const tokenDigest = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
const storedHash = (digest: string) => 'sha256:'+digest;

// Reuse the existing token text column for versioned hashes; no schema change.
// Legacy raw hexadecimal reset tokens remain consumable during their original
// lifetime, without passing the raw capability as a query parameter.
type Candidate = {id: string; userId: string};
async function findCandidate(digest: string): Promise<Candidate | null> {
  const exact = await db.execute(sql<{id:string;user_id:string}>`
    SELECT id,user_id FROM password_reset_tokens
    WHERE token=${storedHash(digest)} AND used_at IS NULL AND expires_at>NOW()
    LIMIT 1`);
  const current = exact.rows[0] as {id:string;user_id:string}|undefined;
  if (current) return {id:current.id,userId:current.user_id};
  const legacy = await db.execute(sql<{id:string;user_id:string}>`
    SELECT id,user_id FROM password_reset_tokens
    WHERE token ~ '^[0-9a-f]{64}$'
      AND encode(sha256(convert_to(token,'UTF8')),'hex')=${digest}
      AND used_at IS NULL AND expires_at>NOW()
    LIMIT 1`);
  const row = legacy.rows[0] as {id:string;user_id:string}|undefined;
  return row ? {id:row.id,userId:row.user_id} : null;
}

export async function issuePasswordResetForAddress(email: string): Promise<{
  userId: string; email: string; token: string; expiresAt: Date;
}|null> {
  const token = randomBytes(32).toString('hex');
  const digest = tokenDigest(token);
  return db.transaction(async tx=>{
    const result = await tx.execute(sql<{id:string;email:string}>`
      SELECT id,email FROM users WHERE email=${email} AND status='active' FOR UPDATE`);
    const user = result.rows[0] as {id:string;email:string}|undefined;
    if(!user) return null;
    // Only the latest one-hour capability remains eligible. The transaction
    // ends before email delivery; no network IO under a database lock.
    await tx.update(passwordResetTokens).set({usedAt:sql`NOW()`}).where(and(
      eq(passwordResetTokens.userId,user.id),isNull(passwordResetTokens.usedAt),
    ));
    const [inserted] = await tx.insert(passwordResetTokens).values({
      userId:user.id,token:storedHash(digest),expiresAt:sql`NOW()+INTERVAL '1 hour'`,
    }).returning({expiresAt:passwordResetTokens.expiresAt});
    if(!inserted)throw new Error('Password reset capability insertion not confirmed');
    return {userId:user.id,email:user.email,token,expiresAt:inserted.expiresAt};
  });
}

export async function consumePasswordReset(token: string, newPassword: string): Promise<string | null> {
  if(!TOKEN_SHAPE.test(token))return null;
  const digest=tokenDigest(token);
  const candidate=await findCandidate(digest);
  if(!candidate)return null;
  const passwordHash=await hashPassword(newPassword);
  return db.transaction(async tx=>{
    // Same lock order as issuance prevents parallel reset attempts from
    // changing the password twice or racing token invalidation.
    const current=await tx.execute(sql<{id:string}>`
      SELECT id FROM users WHERE id=${candidate.userId} AND status='active' FOR UPDATE`);
    if(current.rows.length!==1)return null;
    const locked=await tx.execute(sql<{id:string}>`
      SELECT id FROM password_reset_tokens
      WHERE id=${candidate.id} AND user_id=${candidate.userId}
        AND used_at IS NULL AND expires_at>NOW()
        AND (token=${storedHash(digest)} OR
          (token ~ '^[0-9a-f]{64}$' AND encode(sha256(convert_to(token,'UTF8')),'hex')=${digest}))
      FOR UPDATE`);
    if(locked.rows.length!==1)return null;
    const [updated]=await tx.update(users).set({
      passwordHash,tokenVersion:sql`token_version + 1`,updatedAt:sql`NOW()`,
    }).where(and(eq(users.id,candidate.userId),eq(users.status,'active')))
      .returning({id:users.id});
    if(!updated)return null;
    await tx.update(passwordResetTokens).set({usedAt:sql`NOW()`}).where(and(
      eq(passwordResetTokens.userId,candidate.userId),isNull(passwordResetTokens.usedAt),
    ));
    return updated.id;
  });
}
