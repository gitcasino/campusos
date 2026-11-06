// Unit tests for the centralized grade calculation (spec.md §5.8 / §7.8).

import { describe, expect, it } from 'vitest';
import { computeGrade } from './grades';

describe('computeGrade', () => {
  it('returns the letter grade for a value inside each band', () => {
    expect(computeGrade(95, 100)).toBe('A');
    expect(computeGrade(85, 100)).toBe('B');
    expect(computeGrade(75, 100)).toBe('C');
    expect(computeGrade(65, 100)).toBe('D');
    expect(computeGrade(55, 100)).toBe('E');
    expect(computeGrade(45, 100)).toBe('F');
  });

  it('accepts the exact lower boundary of every band', () => {
    expect(computeGrade(90, 100)).toBe('A');
    expect(computeGrade(80, 100)).toBe('B');
    expect(computeGrade(70, 100)).toBe('C');
    expect(computeGrade(60, 100)).toBe('D');
    expect(computeGrade(50, 100)).toBe('E');
    expect(computeGrade(0, 100)).toBe('F');
  });

  it('drops to the band below for values immediately under each boundary', () => {
    expect(computeGrade(89.99, 100)).toBe('B');
    expect(computeGrade(79.99, 100)).toBe('C');
    expect(computeGrade(69.99, 100)).toBe('D');
    expect(computeGrade(59.99, 100)).toBe('E');
    expect(computeGrade(49.99, 100)).toBe('F');
  });

  it('computes boundaries from non-100 maximums', () => {
    expect(computeGrade(45, 50)).toBe('A'); // exactly 90%
    expect(computeGrade(8, 10)).toBe('B'); // exactly 80%
    expect(computeGrade(14, 20)).toBe('C'); // exactly 70%
    expect(computeGrade(18, 30)).toBe('D'); // exactly 60%
    expect(computeGrade(0.5, 1)).toBe('E'); // exactly 50%
  });

  it('handles zero and maximum marks', () => {
    expect(computeGrade(0, 100)).toBe('F');
    expect(computeGrade(100, 100)).toBe('A');
  });

  it('supports decimal marks and decimal maximums', () => {
    expect(computeGrade(84.5, 100)).toBe('B');
    expect(computeGrade(73.25, 100)).toBe('C');
    expect(computeGrade(62.5, 125)).toBe('E'); // exactly 50%
    expect(computeGrade(2, 3)).toBe('D'); // 66.66…%
  });

  it('grades above the maximum as A (percent above 100)', () => {
    expect(computeGrade(105, 100)).toBe('A');
    expect(computeGrade(500, 100)).toBe('A');
  });

  it('returns null for negative marks', () => {
    // A negative percentage falls below the F band's floor of 0%.
    expect(computeGrade(-5, 100)).toBeNull();
    expect(computeGrade(-0.5, 10)).toBeNull();
  });

  it('returns null for a zero maximum', () => {
    expect(computeGrade(50, 0)).toBeNull();
    expect(computeGrade(0, 0)).toBeNull();
  });

  it('returns null for a negative maximum', () => {
    expect(computeGrade(50, -100)).toBeNull();
    expect(computeGrade(-50, -100)).toBeNull();
  });

  it('returns null when marks or maximum is NaN', () => {
    expect(computeGrade(Number.NaN, 100)).toBeNull();
    expect(computeGrade(50, Number.NaN)).toBeNull();
    expect(computeGrade(Number.NaN, Number.NaN)).toBeNull();
  });

  it('returns null for infinite values', () => {
    expect(computeGrade(Number.POSITIVE_INFINITY, 100)).toBeNull();
    expect(computeGrade(Number.NEGATIVE_INFINITY, 100)).toBeNull();
    expect(computeGrade(50, Number.POSITIVE_INFINITY)).toBeNull();
    expect(computeGrade(50, Number.NEGATIVE_INFINITY)).toBeNull();
  });
});
