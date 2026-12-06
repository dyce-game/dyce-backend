import {
  ARKESEL_MESSAGE,
  ArkeselOtpProvider,
  MemoryOtpProvider,
  type OtpVerdict,
} from './otp-provider.ts';
import { SmsDeliveryError } from './sms-provider.ts';

const NG = '+2348031234567';

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    const call = { url, init: init ?? {} };
    calls.push(call);
    return respond(call);
  };
  return { fn, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const config = { apiKey: 'main-key', senderId: 'Dyce' };

describe('ArkeselOtpProvider.send', () => {
  it('posts the documented generate request: api-key header, digits-only number, numeric 6-digit code, sms', async () => {
    const { fn, calls } = fakeFetch(() =>
      json({ code: '1000', ussd_code: '*928*01#', message: 'ok' }),
    );
    await new ArkeselOtpProvider(config, fn).send(NG, { expiryMinutes: 5 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://sms.arkesel.com/api/otp/generate');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ 'api-key': 'main-key' });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      expiry: 5,
      length: 6,
      medium: 'sms',
      message: ARKESEL_MESSAGE,
      number: '2348031234567', // no "+"
      sender_id: 'Dyce',
      type: 'numeric',
    });
  });

  it('keeps the expiry within the 1 to 10 minutes Arkesel allows, and can ask for a voice call', async () => {
    const { fn, calls } = fakeFetch(() => json({ code: '1000' }));
    const p = new ArkeselOtpProvider(config, fn);
    await p.send(NG, { expiryMinutes: 0 });
    await p.send(NG, { expiryMinutes: 30, medium: 'voice' });
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ expiry: 1, medium: 'sms' });
    expect(JSON.parse(calls[1]!.init.body as string)).toMatchObject({
      expiry: 10,
      medium: 'voice',
    });
  });

  it('uses the base URL override and strips a trailing slash', async () => {
    const { fn, calls } = fakeFetch(() => json({ code: '1000' }));
    await new ArkeselOtpProvider({ ...config, baseUrl: 'https://eu.example.test/' }, fn).send(NG, {
      expiryMinutes: 5,
    });
    expect(calls[0]!.url).toBe('https://eu.example.test/api/otp/generate');
  });

  it('turns a bad key, a validation error, a provider error and a network error into SmsDeliveryError', async () => {
    for (const status of [401, 422, 500]) {
      const { fn } = fakeFetch(() => json({ message: 'no' }, status));
      await expect(
        new ArkeselOtpProvider(config, fn).send(NG, { expiryMinutes: 5 }),
      ).rejects.toBeInstanceOf(SmsDeliveryError);
    }
    const boom = async () => {
      throw new Error('down');
    };
    await expect(
      new ArkeselOtpProvider(config, boom).send(NG, { expiryMinutes: 5 }),
    ).rejects.toThrow(/network error/);
  });

  it('treats a 200 that is not code 1000 as a failure, and never puts the number in the error', async () => {
    const { fn } = fakeFetch(() => json({ code: '1102', message: 'Invalid phone number' }));
    const err = await new ArkeselOtpProvider(config, fn)
      .send(NG, { expiryMinutes: 5 })
      .catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(SmsDeliveryError);
    expect((err as Error).message).not.toContain('8031234567');
  });
});

describe('ArkeselOtpProvider.check', () => {
  const verdictFor = async (body: unknown, status = 200): Promise<OtpVerdict> => {
    const { fn } = fakeFetch(() => json(body, status));
    return new ArkeselOtpProvider(config, fn).check(NG, '123456');
  };

  it('posts the documented verify request', async () => {
    const { fn, calls } = fakeFetch(() => json({ code: '1100', message: 'Successful' }));
    await new ArkeselOtpProvider(config, fn).check(NG, '173882');
    expect(calls[0]!.url).toBe('https://sms.arkesel.com/api/otp/verify');
    expect(calls[0]!.init.headers).toMatchObject({ 'api-key': 'main-key' });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      code: '173882',
      number: '2348031234567',
    });
  });

  it('maps the status codes: 1100 valid, 1105 expired, 1104 and the request errors invalid', async () => {
    await expect(verdictFor({ code: '1100' })).resolves.toBe('valid');
    await expect(verdictFor({ code: '1105' })).resolves.toBe('expired');
    await expect(verdictFor({ code: '1104' })).resolves.toBe('invalid');
    for (const c of ['1101', '1102', '1103'])
      await expect(verdictFor({ code: c }, 422)).resolves.toBe('invalid');
  });

  it('reads the verdict from a 4xx body too (Arkesel answers a wrong code with an error status)', async () => {
    await expect(verdictFor({ code: '1104', message: 'Invalid code' }, 422)).resolves.toBe(
      'invalid',
    );
  });

  it('cannot say when Arkesel has an internal error, a 5xx, a bad key, or is unreachable', async () => {
    await expect(verdictFor({ code: '1106' })).rejects.toBeInstanceOf(SmsDeliveryError);
    await expect(verdictFor({}, 500)).rejects.toBeInstanceOf(SmsDeliveryError);
    await expect(verdictFor({ message: 'bad key' }, 401)).rejects.toBeInstanceOf(SmsDeliveryError);
    const boom = async () => {
      throw new Error('down');
    };
    await expect(new ArkeselOtpProvider(config, boom).check(NG, '123456')).rejects.toBeInstanceOf(
      SmsDeliveryError,
    );
  });
});

describe('MemoryOtpProvider', () => {
  it('makes a code per send, accepts only the live one, and can be told a code expired', async () => {
    const otp = new MemoryOtpProvider();
    await otp.send(NG, { expiryMinutes: 5 });
    const live = otp.codeFor(NG);
    expect(live).toMatch(/^\d{6}$/);
    await expect(otp.check(NG, live)).resolves.toBe('valid');
    await expect(otp.check(NG, '000000')).resolves.toBe('invalid');
    otp.expire(NG);
    await expect(otp.check(NG, live)).resolves.toBe('expired');
  });
});
