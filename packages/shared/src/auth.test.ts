import { isNigerian, maskPhone, normalizePhone, regionOf } from './phone.ts';
import {
  ageGateSchema,
  birthDateSchema,
  isAdultByBirthDate,
  isAdultByBirthYear,
  nextOnboardingStep,
  otpVerifySchema,
  usernameSchema,
  type OnboardingState,
} from './schemas/auth.ts';

describe('normalizePhone', () => {
  it.each([
    ['08031234567', 'NG', '+2348031234567'],
    ['0803 123 4567', 'NG', '+2348031234567'],
    ['+234 803 123 4567', undefined, '+2348031234567'],
    ['+44 7911 123456', undefined, '+447911123456'],
    ['(415) 555-2671', 'US', '+14155552671'],
  ])('%s (%s) -> %s', (input, country, expected) => {
    expect(normalizePhone(input, country)).toBe(expected);
  });

  it.each(['', '123', 'not a number', '+234 12', '0803123456789012345678901234567890'])(
    'rejects %j',
    (input) => {
      expect(normalizePhone(input, 'NG')).toBeNull();
    },
  );

  it('a national number without a country is rejected, not guessed', () => {
    expect(normalizePhone('08031234567')).toBeNull();
  });
});

describe('regionOf', () => {
  it('finds the country of an E.164 number', () => {
    expect(regionOf('+2348031234567')).toBe('NG');
    expect(regionOf('+447400123456')).toBe('GB'); // +44 7911 is Guernsey, not the UK
    expect(regionOf('+233201234567')).toBe('GH');
  });

  it("lets a Nigerian user's national-format contacts be read correctly on a phone set to another region", () => {
    // the bug this prevents: reading "0803 ..." with the device region (US) drops the contact
    expect(normalizePhone('0803 555 0777', 'US')).toBeNull();
    expect(normalizePhone('0803 555 0777', regionOf('+2348035550142'))).toBe('+2348035550777');
  });
});

describe('maskPhone / isNigerian', () => {
  it('never reveals more than the last 4 digits', () => {
    const masked = maskPhone('+2348031234567');
    expect(masked).toBe('+234••••••4567');
    expect(masked).not.toContain('803');
    expect(masked.endsWith('4567')).toBe(true);
  });
  it('routes +234 to the Nigerian provider', () => {
    expect(isNigerian('+2348031234567')).toBe(true);
    expect(isNigerian('+447911123456')).toBe(false);
  });
});

describe('usernameSchema', () => {
  it('accepts valid names and lowercases them', () => {
    expect(usernameSchema.parse('Ada_99')).toBe('ada_99');
    expect(usernameSchema.parse('  tunde.k  ')).toBe('tunde.k');
    expect(usernameSchema.parse('a_b')).toBe('a_b');
    expect(usernameSchema.parse('a'.repeat(20))).toHaveLength(20);
  });
  it.each(['ab', 'a'.repeat(21), '.ada', 'ada.', 'a..da', 'ada!', 'ad a', 'ada-ada', 'ÀdÀ'])(
    'rejects %j',
    (name) => {
      expect(usernameSchema.safeParse(name).success).toBe(false);
    },
  );
  it.each(['dyce', 'Admin', 'SUPPORT', 'official'])('blocks reserved name %j', (name) => {
    expect(usernameSchema.safeParse(name).success).toBe(false);
  });
});

describe('otpVerifySchema', () => {
  it('needs exactly six digits', () => {
    const ok = otpVerifySchema.safeParse({ phone: '0803 123 4567', country: 'ng', code: '123456' });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.country).toBe('NG');
    for (const code of ['12345', '1234567', 'abcdef', '12 456', '']) {
      expect(otpVerifySchema.safeParse({ phone: '08031234567', code }).success).toBe(false);
    }
  });
});

describe('age rule (ADR-007)', () => {
  it('treats 19+ by birth year as adult, 18 and under as not', () => {
    expect(isAdultByBirthYear(2007, 2026)).toBe(true); // 19
    expect(isAdultByBirthYear(2008, 2026)).toBe(false); // 17 or 18: ambiguous, so no
    expect(isAdultByBirthYear(2015, 2026)).toBe(false);
  });
});

describe('date of birth', () => {
  const on = (iso: string) => new Date(`${iso}T12:00:00Z`);

  it('is an adult from the 18th birthday, not before', () => {
    expect(isAdultByBirthDate('2008-06-01', on('2026-06-01'))).toBe(true); // 18 today
    expect(isAdultByBirthDate('2008-06-02', on('2026-06-01'))).toBe(false); // 18 tomorrow
    expect(isAdultByBirthDate('2008-12-31', on('2026-06-01'))).toBe(false);
    expect(isAdultByBirthDate('2007-12-31', on('2026-06-01'))).toBe(true); // 18 since December
    expect(isAdultByBirthDate('1990-01-01', on('2026-06-01'))).toBe(true);
    expect(isAdultByBirthDate('2015-06-01', on('2026-06-01'))).toBe(false);
  });

  it('counts a 29 February birthday from 1 March in a year with no 29 February', () => {
    expect(isAdultByBirthDate('2008-02-29', on('2026-02-28'))).toBe(false);
    expect(isAdultByBirthDate('2008-02-29', on('2026-03-01'))).toBe(true);
  });

  it('accepts a real past date and refuses the rest', () => {
    expect(birthDateSchema.safeParse('1994-03-09').success).toBe(true);
    expect(birthDateSchema.safeParse('1900-01-01').success).toBe(true);
    for (const bad of [
      '1994-02-30', // no such day
      '1994-13-01',
      '2001-02-29', // not a leap year
      '94-03-09',
      '1994/03/09',
      '1899-12-31',
      '2999-01-01', // the future
      '',
    ]) {
      expect(birthDateSchema.safeParse(bad).success).toBe(false);
    }
    expect(birthDateSchema.safeParse(20000101).success).toBe(false);
  });

  it('the age gate takes a date, or (an older app) a birth year', () => {
    expect(ageGateSchema.safeParse({ birthDate: '1990-01-01' }).success).toBe(true);
    expect(ageGateSchema.safeParse({ birthYear: 1990 }).success).toBe(true);
    expect(ageGateSchema.safeParse({}).success).toBe(false);
    expect(ageGateSchema.safeParse({ birthDate: '1990-02-30' }).success).toBe(false);
  });
});

describe('nextOnboardingStep', () => {
  const base: OnboardingState = {
    hasProfile: false,
    birthdate: false,
    contacts: false,
    avatar: false,
    bonusGranted: false,
    notifications: false,
  };
  it('walks the spec order', () => {
    expect(nextOnboardingStep(base)).toBe('username');
    expect(nextOnboardingStep({ ...base, hasProfile: true })).toBe('birthdate');
    expect(nextOnboardingStep({ ...base, hasProfile: true, birthdate: true })).toBe('contacts');
    const past = { ...base, hasProfile: true, birthdate: true };
    expect(nextOnboardingStep({ ...past, contacts: true })).toBe('avatar');
    expect(nextOnboardingStep({ ...past, contacts: true, avatar: true })).toBe('bonus');
    expect(
      nextOnboardingStep({
        hasProfile: true,
        birthdate: true,
        contacts: true,
        avatar: true,
        bonusGranted: true,
        notifications: false,
      }),
    ).toBe('notifications');
    expect(
      nextOnboardingStep({
        hasProfile: true,
        birthdate: true,
        contacts: true,
        avatar: true,
        bonusGranted: true,
        notifications: true,
      }),
    ).toBe('done');
  });
  it('resumes at the earliest unfinished step even if later ones are done', () => {
    expect(
      nextOnboardingStep({
        ...base,
        hasProfile: true,
        birthdate: true,
        avatar: true,
        notifications: true,
      }),
    ).toBe('contacts');
    expect(
      nextOnboardingStep({ ...base, hasProfile: true, avatar: true, notifications: true }),
    ).toBe('birthdate');
  });
});
