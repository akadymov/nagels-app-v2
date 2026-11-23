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
  resolveRegisteredJoinName,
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

describe('resolveRegisteredJoinName', () => {
  it('keeps a real store name', () => {
    expect(resolveRegisteredJoinName('Ryabina', { display_name: 'Other' })).toBe('Ryabina');
  });
  it('falls back through metadata in order', () => {
    expect(resolveRegisteredJoinName('Guest', { display_name: 'Dn', given_name: 'Gn' })).toBe('Dn');
    expect(resolveRegisteredJoinName('', { given_name: ' Gn ', name: 'N' })).toBe('Gn');
    expect(resolveRegisteredJoinName(null, { name: 'N', full_name: 'F' })).toBe('N');
    expect(resolveRegisteredJoinName('Guest 12', { full_name: 'Full Name' })).toBe('Full Name');
  });
  it('skips placeholder / non-string metadata values', () => {
    expect(resolveRegisteredJoinName('Guest', { display_name: 'Guest 9', given_name: 42, name: 'Akula' })).toBe('Akula');
  });
  it('caps at 20 chars', () => {
    expect(resolveRegisteredJoinName('Guest', { full_name: 'A'.repeat(30) })).toBe('A'.repeat(20));
  });
  it('null when nothing usable', () => {
    expect(resolveRegisteredJoinName('Guest', { display_name: '  ' })).toBeNull();
    expect(resolveRegisteredJoinName(undefined, undefined)).toBeNull();
  });
});
