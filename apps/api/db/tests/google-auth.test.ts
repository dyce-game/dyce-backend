import { AuthService } from '../../src/auth/auth.service.ts';
import {
  FirebaseTokenError,
  type GoogleIdentity,
  type GoogleVerifier,
} from '../../src/auth/firebase-verifier.ts';
import { TokenService } from '../../src/auth/tokens.ts';
import { MemoryEmailProvider } from '../../src/email/email-provider.ts';
import { MemorySmsProvider } from '../../src/sms/sms-provider.ts';
import { createTestDb, type TestDb } from '../testing/testDb.ts';

const SECRET = 'k'.repeat(40);

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

/** A verifier that answers from a table: the token text is the key. */
class FakeGoogle implements GoogleVerifier {
  people = new Map<string, GoogleIdentity>();
  down = false;
  async verify(idToken: string): Promise<GoogleIdentity> {
    if (this.down) throw new Error('google unreachable');
    const who = this.people.get(idToken);
    if (!who) throw new FirebaseTokenError('bad');
    return who;
  }
}

function harness(withGoogle = true) {
  const clock = new Date('2026-12-06T10:00:00Z');
  const mail = new MemoryEmailProvider();
  const google = new FakeGoogle();
  const warnings: string[] = [];
  const auth = new AuthService(
    db.app,
    new MemorySmsProvider(),
    new TokenService(SECRET, { accessTtlSeconds: 900 }, () => clock),
    { phoneSecret: SECRET, otpTtlSeconds: 300, refreshTtlDays: 30 },
    () => clock,
    { warn: (m) => warnings.push(m) },
    mail,
    undefined,
    withGoogle ? google : undefined,
  );
  return { auth, mail, google, warnings };
}

let n = 0;
const freshEmail = () => `g${++n}.${Math.random().toString(36).slice(2, 8)}@example.com`;
const code = (c: string) => expect.objectContaining({ code: c });

describe('continue with Google', () => {
  it('creates an account for a new address, then logs the same account back in', async () => {
    const h = harness();
    const email = freshEmail();
    h.google.people.set('t1', { uid: 'u1', email, name: 'Ada' });
    const first = await h.auth.signInWithGoogle({ idToken: 't1' });
    expect(first.isNewUser).toBe(true);
    const again = await h.auth.signInWithGoogle({ idToken: 't1' });
    expect(again.isNewUser).toBe(false);
    expect(again.userId).toBe(first.userId);
  });

  it('is the same account as signing in with that address by email code', async () => {
    const h = harness();
    const email = freshEmail();
    await h.auth.requestEmailOtp({ email });
    const byEmail = await h.auth.verifyEmailOtp({ email, code: h.mail.lastCode() });
    h.google.people.set('t2', { uid: 'u2', email: email.toUpperCase() });
    const byGoogle = await h.auth.signInWithGoogle({ idToken: 't2' });
    expect(byGoogle.userId).toBe(byEmail.userId);
    expect(byGoogle.isNewUser).toBe(false);
  });

  it('records the address as verified and keeps only a masked hint', async () => {
    const h = harness();
    const email = freshEmail();
    h.google.people.set('t3', { uid: 'u3', email });
    const s = await h.auth.signInWithGoogle({ idToken: 't3' });
    const r = await db.admin.query<{ email_hint: string | null; email_verified_at: Date | null }>(
      'SELECT email_hint, email_verified_at FROM users WHERE id = $1',
      [s.userId],
    );
    expect(r.rows[0]!.email_verified_at).not.toBeNull();
    expect(r.rows[0]!.email_hint).not.toContain(email);
  });

  it('refuses a token Firebase would not accept', async () => {
    const h = harness();
    await expect(h.auth.signInWithGoogle({ idToken: 'forged' })).rejects.toMatchObject(
      code('social_token_invalid'),
    );
  });

  it('answers "try again" when Google cannot be reached, and says so in the log', async () => {
    const h = harness();
    h.google.down = true;
    await expect(h.auth.signInWithGoogle({ idToken: 'x' })).rejects.toMatchObject(
      code('social_check_failed'),
    );
    expect(h.warnings.join(' ')).toContain('google sign-in');
  });

  it('is off without a Firebase project, and the methods say so', async () => {
    const off = harness(false);
    await expect(off.auth.signInWithGoogle({ idToken: 'x' })).rejects.toMatchObject(
      code('social_unavailable'),
    );
    expect(off.auth.methods().google).toBe(false);
    expect(harness().auth.methods().google).toBe(true);
  });

  it('does not sign in a disabled account', async () => {
    const h = harness();
    const email = freshEmail();
    h.google.people.set('t4', { uid: 'u4', email });
    const s = await h.auth.signInWithGoogle({ idToken: 't4' });
    await db.admin.query('UPDATE users SET disabled_at = now() WHERE id = $1', [s.userId]);
    await expect(h.auth.signInWithGoogle({ idToken: 't4' })).rejects.toMatchObject(
      code('account_disabled'),
    );
  });
});
