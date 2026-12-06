import { createRemoteJWKSet, jwtVerify, type CryptoKey, type JWTVerifyGetKey } from 'jose';

/** Firebase signs its ID tokens with these keys (rotated by Google, cached by `createRemoteJWKSet`). */
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** What a Firebase ID token for a Google sign-in tells us. The email is Google-verified. */
export type GoogleIdentity = { uid: string; email: string; name?: string };

/** The token is not one we accept (forged, expired, wrong project, not Google, no verified email). */
export class FirebaseTokenError extends Error {}

/** Checks Firebase ID tokens. `GoogleVerifier` is what the auth service needs; tests pass a fake. */
export type GoogleVerifier = { verify(idToken: string): Promise<GoogleIdentity> };

/** jose error codes that mean "this token is bad", as opposed to "we could not reach Google's keys". */
const BAD_TOKEN_CODES = new Set([
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_EXPIRED',
  'ERR_JWT_INVALID',
  'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWKS_NO_MATCHING_KEY',
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
  'ERR_JOSE_ALG_NOT_ALLOWED',
]);

/**
 * Verifies a Firebase Authentication ID token the way Firebase documents it, without the Admin SDK: RS256, signed by
 * Google's securetoken keys, `iss` = https://securetoken.google.com/<project>, `aud` = <project>, not expired, a
 * subject. On top of that the person must have signed in with Google and the email must be verified, because the
 * email is what we find the Dyce account by (ADR-050).
 */
export class FirebaseVerifier implements GoogleVerifier {
  constructor(
    private readonly projectId: string,
    private readonly keys: JWTVerifyGetKey | CryptoKey | Uint8Array = createRemoteJWKSet(
      new URL(FIREBASE_JWKS_URL),
    ),
  ) {}

  async verify(idToken: string): Promise<GoogleIdentity> {
    let payload;
    try {
      // `jwtVerify` overloads on the key type; the union needs a cast to pick one.
      ({ payload } = await jwtVerify(idToken, this.keys as JWTVerifyGetKey, {
        algorithms: ['RS256'],
        issuer: `https://securetoken.google.com/${this.projectId}`,
        audience: this.projectId,
      }));
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code && BAD_TOKEN_CODES.has(code)) throw new FirebaseTokenError(code);
      throw err; // Google's keys could not be fetched: the caller treats this as "try again"
    }
    const provider = (payload['firebase'] as { sign_in_provider?: unknown } | undefined)
      ?.sign_in_provider;
    if (provider !== 'google.com') throw new FirebaseTokenError('not_google');
    if (typeof payload.sub !== 'string' || payload.sub.length === 0)
      throw new FirebaseTokenError('no_subject');
    if (typeof payload['email'] !== 'string' || payload['email_verified'] !== true)
      throw new FirebaseTokenError('email_not_verified');
    return {
      uid: payload.sub,
      email: payload['email'],
      ...(typeof payload['name'] === 'string' ? { name: payload['name'] } : {}),
    };
  }
}
