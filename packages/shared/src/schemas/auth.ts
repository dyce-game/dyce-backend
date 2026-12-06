import { z } from 'zod';
import { CONTENT_BLOCKED, isContentAllowed } from '../content-filter.ts';

/**
 * Username rules (docs/SPEC.md section 4): 3-20 chars, a-z 0-9 . _, unique case-insensitively.
 * Additional rules: no leading/trailing dot, no "..", and reserved names are blocked so nobody can
 * pose as the product or staff. Profanity filtering belongs to trust-safety.
 */
export const USERNAME_PATTERN = /^[a-z0-9_][a-z0-9._]{1,18}[a-z0-9_]$/;

export const RESERVED_USERNAMES: readonly string[] = [
  'dyce',
  'admin',
  'administrator',
  'support',
  'help',
  'official',
  'staff',
  'moderator',
  'mod',
  'system',
  'security',
  'team',
  'root',
  'null',
  'undefined',
  'wallet',
  'bank',
  'pool',
  'cash',
];

export function isReservedUsername(name: string): boolean {
  return RESERVED_USERNAMES.includes(name.toLowerCase());
}

export const usernameSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(USERNAME_PATTERN, 'Use 3-20 letters, numbers, dots or underscores')
      .refine((s) => !s.includes('..'), 'No two dots in a row')
      .refine((s) => !isReservedUsername(s), 'That name is reserved')
      .refine((s) => isContentAllowed(s, 'name'), CONTENT_BLOCKED),
  );

export const countrySchema = z
  .string()
  .length(2)
  .transform((s) => s.toUpperCase());

export const phoneInputSchema = z.string().trim().min(5).max(32);

export const otpRequestSchema = z.object({
  phone: phoneInputSchema,
  country: countrySchema.optional(),
});
export type OtpRequest = z.infer<typeof otpRequestSchema>;

export const OTP_LENGTH = 6;
export const otpCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

export const otpVerifySchema = otpRequestSchema.extend({ code: otpCodeSchema });
export type OtpVerify = z.infer<typeof otpVerifySchema>;

/** Email sign-in (ADR-044): the same one-time-code flow as the phone, sent through Resend. */
export const emailInputSchema = z.string().trim().min(3).max(254);

export const emailOtpRequestSchema = z.object({ email: emailInputSchema });
export type EmailOtpRequest = z.infer<typeof emailOtpRequestSchema>;

export const emailOtpVerifySchema = emailOtpRequestSchema.extend({ code: otpCodeSchema });
export type EmailOtpVerify = z.infer<typeof emailOtpVerifySchema>;

/** Which ways in this server offers (email can be switched off). Public, so the app can hide what is off. */
export type AuthMethods = { phone: true; email: boolean; google: boolean };

/** Continue with Google (ADR-050): the Firebase ID token the app got after Google's own sign-in screen. */
export const googleSignInSchema = z.object({ idToken: z.string().min(100).max(8192) });
export type GoogleSignIn = z.infer<typeof googleSignInSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(256) });

export const profileCreateSchema = z.object({
  username: usernameSchema,
  displayName: z
    .string()
    .trim()
    .max(40)
    .refine((s) => isContentAllowed(s, 'name'), CONTENT_BLOCKED)
    .optional(),
});
export type ProfileCreate = z.infer<typeof profileCreateSchema>;

/** A calendar date as `YYYY-MM-DD` that really exists (no 2001-02-30). */
function isRealDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** Today in UTC as `YYYY-MM-DD`. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** A date of birth: a real date, 1900 or later, not in the future. */
export const birthDateSchema = z
  .string()
  .refine(isRealDate, 'Enter a real date')
  .refine((v) => v >= '1900-01-01', 'Enter a real date')
  .refine((v) => v <= todayIso(), 'A date of birth cannot be in the future');

/**
 * Age gate and the onboarding birthday step. The date of birth is asked once, either in onboarding or, if that was
 * skipped, the first time someone sends or accepts a Pool game, and is never asked again. `birthYear` is the older
 * form (an app from before the date of birth existed); it keeps working, with the conservative rule of ADR-007.
 */
export const ageGateSchema = z.union([
  z.object({ birthDate: birthDateSchema }),
  z.object({ birthYear: z.number().int().min(1900).max(2100) }),
]);
export type AgeGateRequest = z.infer<typeof ageGateSchema>;

/** The adult rule from ADR-007: with only a birth year, 19+ is certainly 18+. */
export function isAdultByBirthYear(birthYear: number, currentYear: number): boolean {
  return currentYear - birthYear >= 19;
}

/** With the full date the rule is exact: 18 or older today (UTC). A 29 February birthday counts from 1 March. */
export function isAdultByBirthDate(birthDate: string, now: Date = new Date()): boolean {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const ny = now.getUTCFullYear();
  const nm = now.getUTCMonth() + 1;
  const nd = now.getUTCDate();
  if (ny - by !== 18) return ny - by > 18;
  return nm > bm || (nm === bm && nd >= bd);
}

// ---- Onboarding ----------------------------------------------------------------------------

/**
 * Order from docs/SPEC.md section 4: Phone -> Code -> Username -> Date of birth (optional) -> Contacts -> Avatar ->
 * Bonus -> Notifications.
 */
export const ONBOARDING_STEPS = [
  'username',
  'birthdate',
  'contacts',
  'avatar',
  'bonus',
  'notifications',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
export type NextStep = OnboardingStep | 'done';

/**
 * Steps the client reports as finished (done or skipped). `username` and `bonus` are derived server-side. `birthdate`
 * is reported when it is skipped; entering a date answers it by itself.
 */
export const clientStepSchema = z.enum(['birthdate', 'contacts', 'avatar', 'notifications']);
export type ClientStep = z.infer<typeof clientStepSchema>;

export type OnboardingState = {
  hasProfile: boolean;
  /** A date of birth was entered, or the step was skipped. */
  birthdate: boolean;
  contacts: boolean;
  avatar: boolean;
  bonusGranted: boolean;
  notifications: boolean;
};

/** Where a (re)launched app should resume. Pure, so the server and the app agree. */
export function nextOnboardingStep(s: OnboardingState): NextStep {
  if (!s.hasProfile) return 'username';
  if (!s.birthdate) return 'birthdate';
  if (!s.contacts) return 'contacts';
  if (!s.avatar) return 'avatar';
  if (!s.bonusGranted) return 'bonus';
  if (!s.notifications) return 'notifications';
  return 'done';
}

export type SessionTokens = {
  accessToken: string;
  refreshToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
};

export type SessionResponse = SessionTokens & {
  userId: string;
  isNewUser: boolean;
  nextStep: NextStep;
};
