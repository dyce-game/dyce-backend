import { hasArkesel, hasTermii, hasTwilio, type Env } from '../config/env.ts';
import { ArkeselOtpProvider, type OtpProvider } from './otp-provider.ts';
import {
  ConsoleSmsProvider,
  RoutedSmsProvider,
  TermiiSmsProvider,
  TwilioSmsProvider,
  type SmsDeliveryError,
  type SmsProvider,
} from './sms-provider.ts';

/**
 * The provider that makes, sends and checks phone sign-in codes (ADR-049), or null to use the text-delivery
 * providers below with a code Dyce made. Only with real SMS and an Arkesel key: development with the console
 * driver never reaches Arkesel, and the fixed test code and App Review logins never do either.
 */
export function buildOtpProvider(env: Env): OtpProvider | null {
  if (env.SMS_DRIVER !== 'real' || !hasArkesel(env)) return null;
  return new ArkeselOtpProvider({
    apiKey: env.ARKESEL_API_KEY!,
    senderId: env.ARKESEL_SENDER_ID,
    baseUrl: env.ARKESEL_BASE_URL,
  });
}

/** Builds the SMS provider from validated config. Env validation already guarantees a safe combination. */
export function buildSmsProvider(
  env: Env,
  onFailure: (err: SmsDeliveryError) => void = () => undefined,
): SmsProvider {
  if (env.SMS_DRIVER === 'console') return new ConsoleSmsProvider();

  const nigeria = hasTermii(env)
    ? new TermiiSmsProvider({
        apiKey: env.TERMII_API_KEY!,
        senderId: env.TERMII_SENDER_ID!,
        baseUrl: env.TERMII_BASE_URL,
        channel: env.TERMII_CHANNEL,
      })
    : null;
  const international = hasTwilio(env)
    ? new TwilioSmsProvider({
        accountSid: env.TWILIO_ACCOUNT_SID!,
        authToken: env.TWILIO_AUTH_TOKEN!,
        from: env.TWILIO_FROM,
        messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
      })
    : null;
  return new RoutedSmsProvider(nigeria, international, onFailure);
}
