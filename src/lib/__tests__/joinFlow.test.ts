jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

import { decideActiveRoomConflict, mapJoinError, resolveStartup } from '../joinFlow';

describe('decideActiveRoomConflict', () => {
  it('none when no active room', () => {
    expect(decideActiveRoomConflict(null, 'AAAAAA')).toBe('none');
  });
  it('same when codes match', () => {
    expect(decideActiveRoomConflict({ code: 'AAAAAA', phase: 'playing' }, 'AAAAAA')).toBe('same');
  });
  it('leaves silently from waiting room', () => {
    expect(decideActiveRoomConflict({ code: 'BBBBBB', phase: 'waiting' }, 'AAAAAA')).toBe('leave-silently');
  });
  it('leaves silently from finished room', () => {
    expect(decideActiveRoomConflict({ code: 'BBBBBB', phase: 'finished' }, 'AAAAAA')).toBe('leave-silently');
  });
  it.each(['betting', 'playing', 'scoring', 'paused'])('asks when active room is mid-game (%s)', (phase) => {
    expect(decideActiveRoomConflict({ code: 'BBBBBB', phase }, 'AAAAAA')).toBe('ask');
  });
});

describe('mapJoinError', () => {
  it('maps spectator errors', () => {
    expect(mapJoinError('too_many_spectators', true)).toBe('spectator.tooMany');
    expect(mapJoinError('cannot_spectate_own_seat', true)).toBe('spectator.cannotJoinAsPlayerAndSpectator');
    expect(mapJoinError('room_not_found', true)).toBe('spectator.roomNotFound');
    expect(mapJoinError('room_finished', true)).toBe('spectator.roomFinished');
    expect(mapJoinError('weird', true)).toBe('spectator.cannotJoin');
  });
  it('maps player errors (server strings)', () => {
    expect(mapJoinError('unknown_room', false)).toBe('join.errorNotFound');
    expect(mapJoinError('room_not_found', false)).toBe('join.errorNotFound');
    expect(mapJoinError('room_full', false)).toBe('join.errorFull');
    expect(mapJoinError('seat_taken', false)).toBe('join.errorFull');
    expect(mapJoinError('room_in_progress', false)).toBe('join.errorStarted');
    expect(mapJoinError('room_finished', false)).toBe('join.errorStarted');
    expect(mapJoinError('not_waiting', false)).toBe('join.errorStarted');
    expect(mapJoinError('weird', false)).toBe('join.errorGeneric');
  });
  it('matches by substring', () => {
    expect(mapJoinError('Error: room_not_found', false)).toBe('join.errorNotFound');
    expect(mapJoinError('Error: room_full (x)', false)).toBe('join.errorFull');
  });
});

describe('resolveStartup', () => {
  const base = { linkCode: null, linkSpectator: false, pending: null, isRegistered: false, active: null };
  const pending = (code: string, asSpectator = false) => ({ code, asSpectator, ts: 1 });

  it('rejoin when there is no link and no pending join', () => {
    expect(resolveStartup({ ...base })).toEqual({ kind: 'rejoin' });
  });
  it('rejoin when there is no link even with an active room', () => {
    expect(resolveStartup({ ...base, active: { code: 'BBBBBB', phase: 'playing' } })).toEqual({ kind: 'rejoin' });
  });
  it('join-screen for a guest with a link and no active room', () => {
    expect(resolveStartup({ ...base, linkCode: 'AAAAAA', linkSpectator: true })).toEqual({
      kind: 'join-screen', code: 'AAAAAA', asSpectator: true, leaveFirst: false,
    });
  });
  it('join-now from pending only (post-Google) when registered', () => {
    expect(resolveStartup({ ...base, pending: pending('AAAAAA', true), isRegistered: true })).toEqual({
      kind: 'join-now', code: 'AAAAAA', asSpectator: true, leaveFirst: false,
    });
  });
  it('link wins over pending (code and spectator flag)', () => {
    expect(resolveStartup({ ...base, linkCode: 'CCCCCC', pending: pending('AAAAAA', true), isRegistered: true })).toEqual({
      kind: 'join-now', code: 'CCCCCC', asSpectator: false, leaveFirst: false,
    });
  });
  it('same-room when link equals the active room code', () => {
    expect(resolveStartup({ ...base, linkCode: 'AAAAAA', active: { code: 'aaaaaa', phase: 'playing' } })).toEqual({ kind: 'same-room' });
  });
  it('confirm-switch with from when the active room is mid-game', () => {
    expect(resolveStartup({ ...base, linkCode: 'AAAAAA', isRegistered: true, active: { code: 'BBBBBB', phase: 'playing' } })).toEqual({
      kind: 'confirm-switch', from: 'BBBBBB', code: 'AAAAAA', asSpectator: false,
    });
  });
  it('confirm-switch when the active room is paused', () => {
    expect(resolveStartup({ ...base, pending: pending('AAAAAA'), active: { code: 'BBBBBB', phase: 'paused' } }).kind).toBe('confirm-switch');
  });
  it('join-now with leaveFirst when active room is waiting and user is registered', () => {
    expect(resolveStartup({ ...base, linkCode: 'AAAAAA', isRegistered: true, active: { code: 'BBBBBB', phase: 'waiting' } })).toEqual({
      kind: 'join-now', code: 'AAAAAA', asSpectator: false, leaveFirst: true,
    });
  });
  it('join-screen with leaveFirst when active room is finished and user is a guest', () => {
    expect(resolveStartup({ ...base, linkCode: 'AAAAAA', active: { code: 'BBBBBB', phase: 'finished' } })).toEqual({
      kind: 'join-screen', code: 'AAAAAA', asSpectator: false, leaveFirst: true,
    });
  });
});
