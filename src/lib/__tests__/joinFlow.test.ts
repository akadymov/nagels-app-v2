jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

import { decideActiveRoomConflict, mapJoinError } from '../joinFlow';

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
