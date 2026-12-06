import { SmsDeliveryError } from './sms-provider.ts';

/**
 * Phone one-time codes made and checked by the provider itself (Arkesel, ADR-049), as opposed to `SmsProvider`, which
 * only delivers text we wrote. Dyce still keeps its own challenge row for every request (cool-down, hourly and daily
 * limits, five wrong tries, expiry); the provider only supplies the code and says whether a guess matches.
 *
 * The number is only ever sent to the provider. Never log it (use maskPhone) or put it in an error message.
 */
export type OtpMedium = 'sms' | 'voice';

/** What the provider says about a guess. `invalid` counts against the five tries; `expired` does not. */
export type OtpVerdict = 'valid' | 'invalid' | 'expired';

export interface OtpProvider {
  /** Generates a code and delivers it (a text, or a spoken call). The code itself never reaches us. */
  send(toE164: string, options: { expiryMinutes: number; medium?: OtpMedium }): Promise<void>;
  /** Asks the provider whether `code` is the live code for this number. Throws SmsDeliveryError if it can't tell. */
  check(toE164: string, code: string): Promise<OtpVerdict>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ArkeselOtpConfig = {
  /** The MAIN SMS API key: Arkesel's OTP endpoints do not work with its "multiple API keys". */
  apiKey: string;
  /** What the message says it is from. 11 characters at most, and it has to be registered with Arkesel. */
  senderId: string;
  baseUrl?: string;
  /** How long to wait for Arkesel before giving up, so a slow provider can't hold a sign-in open. */
  timeoutMs?: number;
};

/** The six-digit length is what the app's code boxes are built for; Arkesel allows 6 to 15. */
export const ARKESEL_CODE_LENGTH = 6;

/** `%otp_code%` and `%expiry%` are Arkesel's own slots, filled in on their side. */
export const ARKESEL_MESSAGE =
  'Your Dyce code is %otp_code%. It expires in %expiry% minutes. Never share it.';

/**
 * Arkesel One Time Password API (https://developers.arkesel.com, "One Time Password (OTP)"):
 *   POST {base}/api/otp/generate   header `api-key`; body expiry (1-10 minutes), length, medium (sms|voice), message,
 *                                  number (international digits, no "+"), sender_id, type (numeric|alphanumeric).
 *                                  Success is `{ "code": "1000" }`.
 *   POST {base}/api/otp/verify     body { code, number }. Answers 1100 valid, 1104 invalid code, 1105 expired,
 *                                  1101 missing field, 1102/1103 invalid number, 1106 internal error.
 * Authentication failures are HTTP 401, validation errors 422, provider errors 500.
 */
export class ArkeselOtpProvider implements OtpProvider {
  constructor(
    private readonly config: ArkeselOtpConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private async post(
    path: string,
    body: unknown,
  ): Promise<{ status: number; json: { code?: unknown } }> {
    const base = (this.config.baseUrl ?? 'https://sms.arkesel.com').replace(/\/$/, '');
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'api-key': this.config.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 10_000),
      });
    } catch {
      throw new SmsDeliveryError('arkesel', 'network error');
    }
    const json = (await res.json().catch(() => ({}))) as { code?: unknown };
    return { status: res.status, json: json && typeof json === 'object' ? json : {} };
  }

  async send(
    toE164: string,
    options: { expiryMinutes: number; medium?: OtpMedium },
  ): Promise<void> {
    const { status, json } = await this.post('/api/otp/generate', {
      // Arkesel takes 1 to 10 minutes
      expiry: Math.min(10, Math.max(1, Math.round(options.expiryMinutes))),
      length: ARKESEL_CODE_LENGTH,
      medium: options.medium ?? 'sms',
      message: ARKESEL_MESSAGE,
      number: toE164.replace(/^\+/, ''), // international format without "+"
      sender_id: this.config.senderId,
      type: 'numeric',
    });
    if (status === 401)
      throw new SmsDeliveryError('arkesel', 'authentication failed (check the main API key)');
    if (status >= 400) throw new SmsDeliveryError('arkesel', `HTTP ${status}`);
    if (String(json.code) !== '1000') {
      throw new SmsDeliveryError('arkesel', `rejected (${String(json.code)})`);
    }
  }

  async check(toE164: string, code: string): Promise<OtpVerdict> {
    const { status, json } = await this.post('/api/otp/verify', {
      code,
      number: toE164.replace(/^\+/, ''),
    });
    if (status === 401)
      throw new SmsDeliveryError('arkesel', 'authentication failed (check the main API key)');
    switch (String(json.code)) {
      case '1100':
        return 'valid';
      case '1105':
        return 'expired';
      // a wrong code, or something about the request that no retry of the same guess would fix: a wasted try
      case '1104':
      case '1101':
      case '1102':
      case '1103':
        return 'invalid';
      default:
        // 1106 (their internal error), a 5xx, or an answer we don't know: we can't say the guess was wrong
        throw new SmsDeliveryError(
          'arkesel',
          `verify unavailable (HTTP ${status}, ${String(json.code)})`,
        );
    }
  }
}

/** Tests: a provider that makes its own codes and remembers what it was asked. */
export class MemoryOtpProvider implements OtpProvider {
  readonly sent: { to: string; medium: OtpMedium; expiryMinutes: number }[] = [];
  readonly checked: { to: string; code: string }[] = [];
  failSendWith: string | null = null;
  failCheckWith: string | null = null;
  private readonly live = new Map<string, string>();
  private n = 0;

  async send(
    toE164: string,
    options: { expiryMinutes: number; medium?: OtpMedium },
  ): Promise<void> {
    if (this.failSendWith) throw new SmsDeliveryError('memory-otp', this.failSendWith);
    this.n += 1;
    this.live.set(toE164, String(100000 + ((this.n * 7919) % 900000)));
    this.sent.push({
      to: toE164,
      medium: options.medium ?? 'sms',
      expiryMinutes: options.expiryMinutes,
    });
  }

  async check(toE164: string, code: string): Promise<OtpVerdict> {
    if (this.failCheckWith) throw new SmsDeliveryError('memory-otp', this.failCheckWith);
    this.checked.push({ to: toE164, code });
    const live = this.live.get(toE164);
    if (live === 'expired') return 'expired';
    return live === code ? 'valid' : 'invalid';
  }

  /** The code the provider "sent" to this number most recently (what the person would read on their phone). */
  codeFor(toE164: string): string {
    const code = this.live.get(toE164);
    if (!code) throw new Error('No OTP sent');
    return code;
  }

  /** Make the live code for this number count as expired from now on. */
  expire(toE164: string): void {
    this.live.set(toE164, 'expired');
  }
}
