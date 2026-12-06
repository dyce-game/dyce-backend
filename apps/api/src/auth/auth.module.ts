import { Logger, Module } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type pg from 'pg';
import { validateEnv } from '../config/env.ts';
import { PG_POOL } from '../db/db.module.ts';
import { LedgerModule } from '../ledger/ledger.module.ts';
import { LedgerRepo } from '../ledger/ledger.repo.ts';
import { ProfileController } from '../profile/profile.controller.ts';
import { ProfileService } from '../profile/profile.service.ts';
import { buildOtpProvider, buildSmsProvider } from '../sms/sms.factory.ts';
import type { OtpProvider } from '../sms/otp-provider.ts';
import type { SmsProvider } from '../sms/sms-provider.ts';
import { buildEmailProvider } from '../email/email.factory.ts';
import type { EmailProvider } from '../email/email-provider.ts';
import { AuthController, IdentityController } from './auth.controller.ts';
import { AuthGuard } from './auth.guard.ts';
import { AuthService } from './auth.service.ts';
import { FirebaseVerifier, type GoogleVerifier } from './firebase-verifier.ts';
import { parseReviewLogins } from './review-logins.ts';
import { TokenService } from './tokens.ts';

const SMS_PROVIDER = Symbol('SMS_PROVIDER');
/** `null` unless real SMS and ARKESEL_API_KEY: phone codes are then made and checked by Arkesel. */
const OTP_PROVIDER = Symbol('OTP_PROVIDER');
/** `null` when EMAIL_AUTH_ENABLED=false: email sign-in is then off everywhere. */
const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');
/** `null` without FIREBASE_PROJECT_ID: "Continue with Google" is then off (ADR-050). */
const GOOGLE_VERIFIER = Symbol('GOOGLE_VERIFIER');
const log = new Logger('Auth');

/** Nightly housekeeping for spent OTP challenges and long-dead refresh tokens. */
export class AuthMaintenance {
  constructor(private readonly auth: AuthService) {}

  @Cron('0 3 * * *')
  async purge(): Promise<void> {
    const r = await this.auth.purgeExpired();
    log.log(`purged ${r.otp} otp challenges and ${r.refresh} refresh tokens`);
  }
}

@Module({
  imports: [LedgerModule],
  controllers: [AuthController, IdentityController, ProfileController],
  providers: [
    {
      provide: TokenService,
      useFactory: () => {
        // ConfigModule has already validated and loaded the environment by the time providers are built.
        const env = validateEnv(process.env);
        return new TokenService(env.JWT_SECRET, { accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS });
      },
    },
    {
      provide: SMS_PROVIDER,
      useFactory: (): SmsProvider =>
        buildSmsProvider(validateEnv(process.env), (err) =>
          log.warn(`sms delivery failed via ${err.provider}`),
        ),
    },
    {
      // `null` unless real SMS and an Arkesel key: then Arkesel makes, sends and checks the phone codes (ADR-049).
      provide: OTP_PROVIDER,
      useFactory: (): OtpProvider | null => buildOtpProvider(validateEnv(process.env)),
    },
    {
      provide: GOOGLE_VERIFIER,
      useFactory: (): GoogleVerifier | null => {
        const id = validateEnv(process.env).FIREBASE_PROJECT_ID;
        return id ? new FirebaseVerifier(id) : null;
      },
    },
    {
      provide: EMAIL_PROVIDER,
      useFactory: (): EmailProvider | null => {
        const env = validateEnv(process.env);
        return env.EMAIL_AUTH_ENABLED ? buildEmailProvider(env) : null;
      },
    },
    {
      provide: AuthService,
      inject: [PG_POOL, SMS_PROVIDER, TokenService, EMAIL_PROVIDER, OTP_PROVIDER, GOOGLE_VERIFIER],
      useFactory: (
        pool: pg.Pool,
        sms: SmsProvider,
        tokens: TokenService,
        email: EmailProvider | null,
        otp: OtpProvider | null,
        google: GoogleVerifier | null,
      ) => {
        const env = validateEnv(process.env);
        return new AuthService(
          pool,
          sms,
          tokens,
          {
            phoneSecret: env.PHONE_HASH_SALT,
            otpTtlSeconds: env.OTP_TTL_SECONDS,
            refreshTtlDays: env.REFRESH_TTL_DAYS,
            otpTestCode: env.OTP_TEST_CODE,
            reviewCodes: parseReviewLogins(env.REVIEW_LOGINS).codes,
          },
          () => new Date(),
          { warn: (m) => log.warn(m) },
          email ?? undefined,
          otp ?? undefined,
          google ?? undefined,
        );
      },
    },
    {
      provide: ProfileService,
      inject: [PG_POOL, LedgerRepo],
      useFactory: (pool: pg.Pool, ledger: LedgerRepo) => new ProfileService(pool, ledger),
    },
    {
      provide: AuthMaintenance,
      inject: [AuthService],
      useFactory: (auth: AuthService) => new AuthMaintenance(auth),
    },
    AuthGuard,
  ],
  exports: [TokenService, AuthGuard],
})
export class AuthModule {}
