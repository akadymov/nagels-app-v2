/**
 * Join-link flow: pure decision helpers + the join/spectate action.
 * Extracted from NavigatorGuard so the Join screen can reuse it.
 */

import { useRoomStore } from '../store/roomStore';
import { isPlaceholderName, type PendingJoin } from './pendingJoin';

/**
 * phase 'unknown' = an active room id is stored but its state could not be
 * read (RPC error / network). Treated as mid-game so we ask before switching.
 */
export type ActiveRoomInfo = { code: string; phase: string } | null;

export type ActiveRoomConflict = 'none' | 'same' | 'leave-silently' | 'ask';

export function decideActiveRoomConflict(
  active: ActiveRoomInfo,
  linkCode: string,
): ActiveRoomConflict {
  if (!active) return 'none';
  if (active.code.toUpperCase() === linkCode.toUpperCase()) return 'same';
  if (active.phase === 'waiting' || active.phase === 'finished') return 'leave-silently';
  // Mid-game phases and 'unknown' (state lookup failed) both ask.
  return 'ask';
}

export type StartupDecision =
  | { kind: 'rejoin' }
  | { kind: 'same-room' }
  | { kind: 'join-now'; code: string; asSpectator: boolean; leaveFirst: boolean }
  | { kind: 'join-screen'; code: string; asSpectator: boolean; leaveFirst: boolean }
  | { kind: 'confirm-switch'; from: string; code: string; asSpectator: boolean };

/**
 * The single app-start decision: reconcile an invite link (fresh URL or a
 * pending join persisted across the Google redirect) with the user's active
 * room. Pure — the navigator performs any leave/navigation it implies.
 */
export function resolveStartup(args: {
  linkCode: string | null;
  linkSpectator: boolean;
  pending: PendingJoin | null;
  isRegistered: boolean;
  active: ActiveRoomInfo;
}): StartupDecision {
  const { linkCode, linkSpectator, pending, isRegistered, active } = args;
  const rawCode = linkCode ?? pending?.code ?? null;
  if (!rawCode) return { kind: 'rejoin' };
  const code = rawCode.toUpperCase();
  const asSpectator = linkCode ? linkSpectator : !!pending?.asSpectator;

  const conflict = decideActiveRoomConflict(active, code);
  if (conflict === 'same') return { kind: 'same-room' };
  if (conflict === 'ask') return { kind: 'confirm-switch', from: active!.code, code, asSpectator };
  const leaveFirst = conflict === 'leave-silently';
  return isRegistered
    ? { kind: 'join-now', code, asSpectator, leaveFirst }
    : { kind: 'join-screen', code, asSpectator, leaveFirst };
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

/**
 * The server's auth step reuses an EXISTING room_sessions.display_name and
 * join_room ignores the action's display_name, so a returning guest would be
 * seated under their old ("Guest NNNN") name. Push the chosen name onto the
 * session first (no room_id → room_sessions only). Best-effort: a failure
 * must never block the join.
 */
export async function syncSessionName(
  gameClient: { setDisplayName: (name: string) => Promise<unknown> },
  displayName: string,
): Promise<void> {
  const name = (displayName ?? '').trim();
  if (isPlaceholderName(name)) return;
  try {
    const res = (await gameClient.setDisplayName(name)) as { ok?: boolean; error?: string } | undefined;
    if (res && res.ok === false) console.warn('[joinFlow] setDisplayName rejected:', res.error);
  } catch (err) {
    console.warn('[joinFlow] setDisplayName failed, joining anyway:', err);
  }
}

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

    await syncSessionName(gameClient, displayName);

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
  let roomId: string | null = null;
  try {
    const { getActiveRoom } = await import('./activeRoom');
    roomId = await getActiveRoom();
  } catch {
    return null;
  }
  if (!roomId) return null;

  // A stored room whose state we cannot read must not look like "no room":
  // that would let an invite link seat the user in B while mid-game in A.
  const unknown = async (): Promise<ActiveRoomInfo> => {
    let code = '';
    try {
      const { getActiveRoomMeta } = await import('./activeRoom');
      code = (await getActiveRoomMeta())?.code ?? '';
    } catch {}
    return { code, phase: 'unknown' };
  };

  try {
    const { getSupabaseClient } = await import('./supabase/client');
    const { data, error } = await getSupabaseClient().rpc('get_room_state', { p_room_id: roomId });
    if (error) return unknown();
    // A missing room comes back as data with room: null (no error) — genuinely gone.
    const room = (data as any)?.room;
    if (!room?.code) return null;
    return { code: room.code, phase: room.phase };
  } catch {
    return unknown();
  }
}

/**
 * Leave the locally stored active room (player or spectator) and clear the
 * cache. Used when an invite link replaces the current room. Best-effort:
 * the cache is cleared even if the server call fails.
 */
export async function leaveActiveRoom(): Promise<void> {
  try {
    const { getActiveRoom, getActiveRoomMeta, clearActiveRoom } = await import('./activeRoom');
    const roomId = await getActiveRoom();
    if (roomId) {
      const meta = await getActiveRoomMeta();
      const { gameClient } = await import('./gameClient');
      try {
        if (meta?.role === 'spectator') await gameClient.leaveRoomAsSpectator(roomId);
        else await gameClient.leaveRoom(roomId);
      } catch (err) {
        console.warn('[joinFlow] leaveActiveRoom server call failed:', err);
      }
    }
    await clearActiveRoom();
  } catch (err) {
    console.warn('[joinFlow] leaveActiveRoom failed:', err);
  }
}
