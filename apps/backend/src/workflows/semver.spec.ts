import { bumpSemver, formatSemverLabel, SEMVER_PATTERN } from './workflows.service.js';

describe('Workflow 3-part SemVer helpers', () => {
  it('formats explicit semver labels and falls back deterministically for legacy numeric versions', () => {
    expect(formatSemverLabel(1, null)).toBe('1.0.0');
    expect(formatSemverLabel(2, undefined)).toBe('1.0.1');
    expect(formatSemverLabel(3, '2.1.0')).toBe('2.1.0');
    expect(formatSemverLabel(4, 'invalid')).toBe('1.0.3');
  });

  it('bumps patch, minor, and major versions cleanly', () => {
    expect(bumpSemver(null, 'patch')).toBe('1.0.0');
    expect(bumpSemver('1.0.0', 'patch')).toBe('1.0.1');
    expect(bumpSemver('1.0.3', 'minor')).toBe('1.1.0');
    expect(bumpSemver('1.2.4', 'major')).toBe('2.0.0');
    expect(SEMVER_PATTERN.test('12.34.56')).toBe(true);
    expect(SEMVER_PATTERN.test('1.0')).toBe(false);
  });
});
