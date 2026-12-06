import { generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { FirebaseTokenError, FirebaseVerifier } from './firebase-verifier.ts';

const PROJECT = 'dyce-test';

let privateKey: CryptoKey;
let verifier: FirebaseVerifier;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  verifier = new FirebaseVerifier(PROJECT, pair.publicKey);
});

type Claims = Record<string, unknown>;
async function token(
  claims: Claims = {},
  opts: { iss?: string; aud?: string; exp?: string | number; key?: CryptoKey } = {},
): Promise<string> {
  return new SignJWT({
    email: 'ada@example.com',
    email_verified: true,
    name: 'Ada Obi',
    firebase: { sign_in_provider: 'google.com', identities: {} },
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? `https://securetoken.google.com/${PROJECT}`)
    .setAudience(opts.aud ?? PROJECT)
    .setSubject('uid-1')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.key ?? privateKey);
}

describe('FirebaseVerifier', () => {
  it('accepts a Google sign-in token and returns the verified email', async () => {
    await expect(verifier.verify(await token())).resolves.toEqual({
      uid: 'uid-1',
      email: 'ada@example.com',
      name: 'Ada Obi',
    });
  });

  it('refuses a token for another Firebase project', async () => {
    await expect(verifier.verify(await token({}, { aud: 'someone-else' }))).rejects.toBeInstanceOf(
      FirebaseTokenError,
    );
    await expect(
      verifier.verify(await token({}, { iss: 'https://securetoken.google.com/someone-else' })),
    ).rejects.toBeInstanceOf(FirebaseTokenError);
  });

  it('refuses an expired token', async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    await expect(verifier.verify(await token({}, { exp: past }))).rejects.toBeInstanceOf(
      FirebaseTokenError,
    );
  });

  it('refuses a token signed by another key', async () => {
    const other = await generateKeyPair('RS256');
    await expect(
      verifier.verify(await token({}, { key: other.privateKey })),
    ).rejects.toBeInstanceOf(FirebaseTokenError);
  });

  it('refuses other sign-in providers, a missing email and an unverified email', async () => {
    await expect(
      verifier.verify(await token({ firebase: { sign_in_provider: 'password' } })),
    ).rejects.toBeInstanceOf(FirebaseTokenError);
    await expect(verifier.verify(await token({ email: undefined }))).rejects.toBeInstanceOf(
      FirebaseTokenError,
    );
    await expect(verifier.verify(await token({ email_verified: false }))).rejects.toBeInstanceOf(
      FirebaseTokenError,
    );
  });

  it('refuses something that is not a token at all', async () => {
    await expect(verifier.verify('not-a-token')).rejects.toBeInstanceOf(FirebaseTokenError);
  });

  it('lets a failure to reach Google through as a plain error, not a bad token', async () => {
    const down = new FirebaseVerifier(PROJECT, async () => {
      throw new Error('network down');
    });
    const err = await down.verify(await token()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(FirebaseTokenError);
  });
});
