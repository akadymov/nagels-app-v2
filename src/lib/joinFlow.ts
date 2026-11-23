/**
 * Join-link flow: pure decision helpers + the join/spectate action.
 * Extracted from NavigatorGuard so the Join screen can reuse it.
 */

import { useRoomStore } from '../store/roomStore';

export type ActiveRoomInfo = { code: string; phase: string } | null;

export type ActiveRoomConflict = 'none' | 'same' | 'leave-silently' | 'ask';

export function decideActiveRoomConflict(
  active: ActiveRoomInfo,
  linkCode: string,
): ActiveRoomConflict {
  if (!active) return 'none';
  if (active.code.toUpperCase() === linkCode.toUpperCase()) return 'same';
  if (active.phase === 'waiting' || active.phase === 'finished') return 'leave-silently';
  return 'ask';
}

const SPECTATOR_ERRORS: Record<string, string> = {
  too_many_spectators: 'spectator.tooMany',
  cannot_spectate_own_seat: 'spectator.cannotJoinAsPlayerAndSpectator',
  room_not_found: 'spectator.roomNotFound',
  room_finished: 'spectator.roomFinished',
};

// Player errors. Real server strings (joinRoom.ts): unknown_room,
// room_in_progress, room_full, seat_taken. The brief's room_not_found /
// room_finished / not_waiting are kept as aliases.
const PLAYER_ERRORS: Array<[string, string]> = [
  ['unknown_room', 'join.errorNotFound'],
  ['room_not_found', 'join.errorNotFound'],
  ['room_full', 'join.errorFull'],
  ['seat_taken', 'join.errorFull'],
  ['room_in_progress', 'join.errorStarted'],
  ['room_finished', 'join.errorStarted'],
  ['not_waiting', 'join.errorStarted'],
];

export function mapJoinError(raw: string, asSpectator: boolean): string {
  if (asSpectator) {
    const key = Object.keys(SPECTATOR_ERRORS).find((k) => raw.includes(k));
    return key ? SPECTATOR_ERRORS[key] : 'spectator.cannotJoin';
  }
  const hit = PLAYER_ERRORS.find(([k]) => raw.includes(k));
  return hit ? hit[1] : 'join.errorGeneric';
}

export type JoinOutcome =
  | { ok: true; target: 'WaitingRoom' | 'GameTable' }
  | { ok: false; errorKey: string };

export async function performJoin(args: {
  code: string;
  asSpectator: boolean;
  displayName: string;
}): Promise<JoinOutcome> {
  const { code, asSpectator, displayName } = args;
  try {
    const { gameClient } = await import('./gameClient');
    const { setActiveRoom } = await import('./activeRoom');
    const { subscribeRoom } = await import('./realtimeBroadcast');

    if (asSpectator) {
      const result = await gameClient.joinRoomAsSpectator(code);
      if (!result.ok) {
        return { ok: false, errorKey: mapJoinError(String(result.error ?? ''), true) };
      }
      const store = useRoomStore.getState();
      store.setIsSpectator(true);
      store.setMyPlayerId(result.session_id);
      const snap = result.state as any;
      store.applySnapshot(snap, Number(snap?.room?.version ?? 0));
      await setActiveRoom(result.room_id, code, 'spectator');
      subscribeRoom(result.room_id);
      return { ok: true, target: 'GameTable' };
    }

    const result = await gameClient.joinRoom(displayName, code);
    if (result.ok && result.state.room?.id) {
      await setActiveRoom(result.state.room.id, result.state.room.code, 'player');
      subscribeRoom(result.state.room.id);
      return { ok: true, target: 'WaitingRoom' };
    }
    return { ok: false, errorKey: mapJoinError(String((result as any).error ?? ''), false) };
  } catch (err) {
    console.error('[joinFlow] performJoin failed:', err);
    return { ok: false, errorKey: 'join.errorGeneric' };
  }
}

/**
 * The user's currently active room (code + phase), or null.
 * A paused game is stored as phase 'paused' on the room row.
 */
export async function getActiveRoomInfo(): Promise<ActiveRoomInfo> {
  try {
    const { getActiveRoom } = await import('./activeRoom');
    const roomId = await getActiveRoom();
    if (!roomId) return null;
    const { getSupabaseClient } = await import('./supabase/client');
    const { data, error } = await getSupabaseClient().rpc('get_room_state', { p_room_id: roomId });
    if (error || !data) return null;
    const room = (data as any).room;
    if (!room?.code) return null;
    return { code: room.code, phase: room.phase };
  } catch {
    return null;
  }
}
