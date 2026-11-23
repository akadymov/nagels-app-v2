jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

import {
  parsePendingJoin,
  makePendingJoin,
  isPlaceholderName,
  pickPrefillName,
  isValidNickname,
  PENDING_JOIN_TTL_MS,
} from '../pendingJoin';

const NOW = 1_800_000_000_000;

describe('parsePendingJoin', () => {
  it('returns object for fresh JSON', () => {
    const raw = JSON.stringify({ code: 'K7Q2PA', asSpectator: true, ts: NOW - 1000 });
    expect(parsePendingJoin(raw, NOW)).toEqual({ code: 'K7Q2PA', asSpectator: true, ts: NOW - 1000 });
  });
  it('ignores stale pending join', () => {
    const raw = JSON.stringify({ code: 'K7Q2PA', asSpectator: false, ts: NOW - 31 * 60_000 });
    expect(parsePendingJoin(raw, NOW)).toBeNull();
    expect(PENDING_JOIN_TTL_MS).toBe(30 * 60_000);
  });
  it('returns null for missing or garbage', () => {
    expect(parsePendingJoin(null, NOW)).toBeNull();
    expect(parsePendingJoin('not json', NOW)).toBeNull();
    expect(parsePendingJoin('{"code":1}', NOW)).toBeNull();
  });
});

describe('makePendingJoin', () => {
  it('normalizes code', () => {
    expect(makePendingJoin('k7q2pa', false, 0).code).toBe('K7Q2PA');
  });
});

describe('isPlaceholderName', () => {
  it('detects placeholders', () => {
    expect(isPlaceholderName('Guest')).toBe(true);
    expect(isPlaceholderName('guest #4821')).toBe(true);
    expect(isPlaceholderName('  ')).toBe(true);
    expect(isPlaceholderName(null)).toBe(true);
    expect(isPlaceholderName('Andrey')).toBe(false);
  });
});

describe('pickPrefillName', () => {
  it('picks first real name, trimmed', () => {
    expect(pickPrefillName(['Guest', 'Guest #12', ' Andrey '])).toBe('Andrey');
  });
  it('returns empty when all placeholders', () => {
    expect(pickPrefillName(['Guest', null, undefined, ' '])).toBe('');
  });
});

describe('isValidNickname', () => {
  it('validates', () => {
    expect(isValidNickname('')).toBe(false);
    expect(isValidNickname('a'.repeat(21))).toBe(false);
    expect(isValidNickname('Ryabina')).toBe(true);
    expect(isValidNickname('Guest')).toBe(false);
  });
});
