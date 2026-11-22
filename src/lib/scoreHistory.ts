import type { RoomSnapshot } from '../../supabase/functions/_shared/types.ts';

type HistoryEntry = RoomSnapshot['score_history'][number];

/**
 * Score history as the players should see it.
 *
 * `get_room_state` only puts CLOSED hands into `score_history`. While the
 * current hand sits in 'scoring' (the scoreboard is up, nobody has pressed
 * Continue yet) its points live only in `hand_scores`, so totals derived
 * from `score_history` alone lag one hand behind. Append the scoring hand
 * so totals and the per-hand table include it. A 'closed' current hand
 * (finished room) is already in `score_history` and is not added twice.
 */
export function effectiveScoreHistory(
  snapshot: Pick<RoomSnapshot, 'current_hand' | 'hand_scores' | 'score_history'> | null | undefined,
): HistoryEntry[] {
  const history = snapshot?.score_history ?? [];
  const hand = snapshot?.current_hand;
  if (!hand || hand.phase !== 'scoring') return history;
  if (history.some((h) => h.hand_number === hand.hand_number)) return history;
  return [
    ...history,
    { hand_number: hand.hand_number, closed_at: null, scores: (snapshot?.hand_scores ?? []) as HistoryEntry['scores'] },
  ];
}
