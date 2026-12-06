import { NextRequest, NextResponse } from 'next/server';
import { resolveClientIp } from '@/lib/request-ip';
import { z } from 'zod';
import { db } from '@/lib/db';
import { hashPassword, revokeUserSessions } from '@/lib/auth';
import { passwordPolicySchema } from '@/lib/auth/password-policy';
import { parseBody } from '@/lib/validators';
import crypto from 'node:crypto';
import { checkLimit } from '@/lib/security/rate-limiter';
import { evaluateHttpEmergency } from '@/lib/governance/http';
import { SMTPEmailService } from '@/lib/email/smtp';

/**
 * Emergency refusal for this public endpoint. The body is deliberately generic
 * (no control name): the caller is told the service is unavailable, nothing
 * about which control is engaged.
 */
function temporarilyUnavailable() {
  return NextResponse.json(
    { success: false, error: 'SERVICE_UNAVAILABLE', message: 'Password recovery is temporarily unavailable.' },
    { status: 503, headers: { 'retry-after': '60' } },
  );
}

const digest = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

const RESET_TOKEN_EXPIRY_MS = 900_000; // 15 minutes
const resetRequestSchema = z.object({
  email: z.string().trim().email().max(255),
  token: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  newPassword: passwordPolicySchema.optional(),
}).strict().refine(
  ({ token, newPassword }) => Boolean(token) === Boolean(newPassword),
  { message: 'token and newPassword must be provided together' },
);

/** Delegates to the single trusted-proxy resolver — see src/lib/request-ip.ts. */
function getClientIp(request: NextRequest): string {
  return resolveClientIp(request);
}

export async function POST(request: NextRequest) {
  try {
    // Emergency controls: both halves of this endpoint change state (issue a
    // recovery code, or rotate the password), so a global stop, read-only mode
    // or an unreadable emergency state refuses them.
    if (!(await evaluateHttpEmergency(request.method, 'mutating')).allowed) return temporarilyUnavailable();

    const body = await request.json().catch(() => null);
    const parsed = parseBody(resetRequestSchema, body);
    if (parsed.error) {
      return NextResponse.json({ success: false, error: 'BAD_REQUEST', message: parsed.error.message }, { status: 400 });
    }
    const { email, token, newPassword } = parsed.data;

    const normalized = email.toLowerCase();
    const key = `recovery:v2:${digest(normalized)}`;
    const ip = getClientIp(request);
    if (!(await checkLimit(`recovery:ip:${ip}`, 20, 60_000)).allowed || !(await checkLimit(`recovery:${token ? 'apply' : 'request'}:${key}`, 5, 900_000)).allowed) {
      return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429 });
    }
    if (!token) {
      // Emergency controls: delivering the recovery code is an outbound email.
      // It is refused while communication is stopped — before a code is minted,
      // so no credential is left waiting for a message that will never go out.
      if (!(await evaluateHttpEmergency(request.method, 'outbound')).allowed) return temporarilyUnavailable();

      // SECURITY AUDIT: Enforce server-only access and validate SMTP config
      if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
        console.error('[Password Reset] SMTP configuration missing or incomplete');
        await db.auditLog.create({ data: { userId: null, action: 'password_reset_smtp_error', resource: 'Auth', details: JSON.stringify({ error: 'SMTP configuration missing' }) } }).catch(() => {});
        return NextResponse.json({ error: 'Password recovery configuration error. Contact administrator.' }, { status: 503 });
      }
      
      const port = Number(process.env.SMTP_PORT || 587);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        console.error('[Password Reset] SMTP port invalid:', process.env.SMTP_PORT);
        await db.auditLog.create({ data: { userId: null, action: 'password_reset_smtp_error', resource: 'Auth', details: JSON.stringify({ error: 'Invalid SMTP port' }) } }).catch(() => {});
        return NextResponse.json({ error: 'Password recovery configuration error. Contact administrator.' }, { status: 503 });
      }
      
      const user = await db.user.findUnique({ where: { email: normalized }, select: { id: true, isActive: true, email: true } });
      if (user?.isActive) {
        const code = crypto.randomBytes(32).toString('hex'), value = digest(code);
        await db.settings.upsert({ where: { key }, create: { key, value, type: 'string' }, update: { value, updatedAt: new Date() } });
        const transport = new SMTPEmailService({ host: process.env.SMTP_HOST!, port, secure: port === 465, auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASS! } });
        const sent = await transport.send({
          id: '', from: process.env.SMTP_FROM || process.env.SMTP_USER!, to: [user.email], cc: [], bcc: [],
          subject: 'ALO Labs password recovery code', text: `Enter this code in the ALO Labs password recovery form within 15 minutes:\n\n${code}\n\nIf you did not request this, ignore this message.`,
          html: '', attachments: [], headers: {}, inReplyTo: null, references: [],
        });
        if (!sent.success) {
          await db.settings.deleteMany({ where: { key, value } });
          await db.auditLog.create({ data: { userId: user.id, action: 'user.password_reset_delivery_failed', resource: 'User', details: JSON.stringify({ error: 'SMTP delivery failed' }) } }).catch(() => {});
          return NextResponse.json({ error: 'Password recovery delivery failed. Contact administrator.' }, { status: 500 });
        }
        await db.auditLog.create({ data: { userId: user.id, action: 'user.password_reset_requested', resource: 'User', details: '{}' } }).catch(() => {});
      }
      // The credential is delivered only to the account's mailbox, even in development.
      return NextResponse.json({ success: true, message: 'Check your mailbox if this is an active account.' });
    }
    const value = digest(token.toLowerCase());
    const activeIntent = () => ({ key, value, updatedAt: { gt: new Date(Date.now() - RESET_TOKEN_EXPIRY_MS) } });
    const invalid = () => NextResponse.json({ error: 'Invalid or expired recovery code.' }, { status: 400 });
    if (!await db.settings.findFirst({ where: activeIntent(), select: { id: true } })) return invalid();
    const passwordHash = await hashPassword(newPassword!);
    const applied = await db.$transaction(async tx => {
      if ((await tx.settings.deleteMany({ where: activeIntent() })).count !== 1) return false;
      const user = await tx.user.update({ where: { email: normalized, isActive: true }, data: { passwordHash } });
      await revokeUserSessions(user.id, tx);
      await tx.auditLog.create({ data: { userId: user.id, action: 'user.password_reset_completed', resource: 'User', details: '{}' } });
      return true;
    });
    return applied ? NextResponse.json({ success: true, message: 'Password changed. Sign in again.' }) : invalid();
  } catch {
    // SECURITY AUDIT: Log server-side errors for password reset
    await db.auditLog.create({ data: { userId: null, action: 'password_reset_server_error', resource: 'Auth', details: '{}' } }).catch(() => {});
    return NextResponse.json({ error: 'Password recovery is unavailable.' }, { status: 500 });
  }
}
