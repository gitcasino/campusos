// Unit tests for the shared validation primitives.
//
// The primitives replace literals that were repeated in the route modules
// and the service layer; these tests pin the values so the consolidation
// cannot silently widen or narrow the accepted input.

import { describe, expect, it } from 'vitest';
import {
  DURATION_SEMESTERS_MAX,
  DURATION_SEMESTERS_MIN,
  SEMESTER_MAX,
  SEMESTER_MIN,
  durationSemestersSchema,
  emailSchema,
  nameSchema,
  phoneSchema,
  publicationStateSchema,
  semesterSchema,
  uuidSchema,
  weekdaySchema,
} from './validation';

describe('uuidSchema', () => {
  it('accepts a uuid', () => {
    expect(uuidSchema.parse('11111111-1111-4111-8111-111111111111')).toBe(
      '11111111-1111-4111-8111-111111111111'
    );
  });

  it('rejects a non-uuid with the documented message', () => {
    expect(() => uuidSchema.parse('nope')).toThrow('Invalid id');
  });
});

describe('publicationStateSchema', () => {
  it('accepts the three publication states', () => {
    expect(publicationStateSchema.parse('draft')).toBe('draft');
    expect(publicationStateSchema.parse('published')).toBe('published');
    expect(publicationStateSchema.parse('archived')).toBe('archived');
  });

  it('rejects any other state', () => {
    expect(() => publicationStateSchema.parse('hidden')).toThrow();
  });
});

describe('weekdaySchema', () => {
  it('accepts every weekday', () => {
    for (const day of [
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
      'sunday',
    ]) {
      expect(weekdaySchema.parse(day)).toBe(day);
    }
  });

  it('rejects anything else', () => {
    expect(() => weekdaySchema.parse('someday')).toThrow();
  });
});

describe('semesterSchema', () => {
  it('accepts the boundaries', () => {
    expect(semesterSchema.parse(SEMESTER_MIN)).toBe(SEMESTER_MIN);
    expect(semesterSchema.parse(SEMESTER_MAX)).toBe(SEMESTER_MAX);
  });

  it('rejects a semester below the minimum', () => {
    expect(() => semesterSchema.parse(SEMESTER_MIN - 1)).toThrow();
  });

  it('rejects a semester above the maximum', () => {
    expect(() => semesterSchema.parse(SEMESTER_MAX + 1)).toThrow();
  });

  it('rejects a fractional semester', () => {
    expect(() => semesterSchema.parse(1.5)).toThrow();
  });
});

describe('durationSemestersSchema', () => {
  it('accepts the boundaries', () => {
    expect(durationSemestersSchema.parse(DURATION_SEMESTERS_MIN)).toBe(DURATION_SEMESTERS_MIN);
    expect(durationSemestersSchema.parse(DURATION_SEMESTERS_MAX)).toBe(DURATION_SEMESTERS_MAX);
  });

  it('rejects a duration outside the boundaries', () => {
    expect(() => durationSemestersSchema.parse(DURATION_SEMESTERS_MIN - 1)).toThrow();
    expect(() => durationSemestersSchema.parse(DURATION_SEMESTERS_MAX + 1)).toThrow();
  });
});

describe('nameSchema / emailSchema / phoneSchema', () => {
  it('accepts a name of 1 to 100 characters', () => {
    expect(nameSchema.parse('A')).toBe('A');
    expect(nameSchema.parse('x'.repeat(100))).toHaveLength(100);
  });

  it('rejects an empty or overlong name', () => {
    expect(() => nameSchema.parse('')).toThrow();
    expect(() => nameSchema.parse('x'.repeat(101))).toThrow();
  });

  it('accepts an email address and rejects a malformed one', () => {
    expect(emailSchema.parse('ada@example.com')).toBe('ada@example.com');
    expect(() => emailSchema.parse('ada@')).toThrow();
  });

  it('accepts an optional phone of up to 32 characters', () => {
    expect(phoneSchema.parse(undefined)).toBeUndefined();
    expect(phoneSchema.parse('555-0100')).toBe('555-0100');
    expect(() => phoneSchema.parse('x'.repeat(33))).toThrow();
  });
});
