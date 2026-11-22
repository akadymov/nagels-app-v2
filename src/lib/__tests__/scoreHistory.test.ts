import { effectiveScoreHistory } from '../scoreHistory';

const closedHand1 = {
  hand_number: 1,
  closed_at: '2026-11-22T20:00:00Z',
  scores: [
    { hand_id: 'h1', session_id: 'a', bet: 1, taken_tricks: 1, hand_score: 11 },
    { hand_id: 'h1', session_id: 'b', bet: 0, taken_tricks: 1, hand_score: 1 },
  ],
};

const currentScores = [
  { hand_id: 'h2', session_id: 'a', bet: 2, taken_tricks: 2, hand_score: 12 },
  { hand_id: 'h2', session_id: 'b', bet: 0, taken_tricks: 0, hand_score: 10 },
];

const snap = (phase: string | null, history = [closedHand1]) => ({
  current_hand: phase ? ({ id: 'h2', hand_number: 2, phase } as any) : null,
  hand_scores: currentScores as any,
  score_history: history as any,
});

describe('effectiveScoreHistory', () => {
  it('returns [] for a null snapshot', () => {
    expect(effectiveScoreHistory(null)).toEqual([]);
  });

  it('returns only closed hands while the current hand is being played', () => {
    expect(effectiveScoreHistory(snap('playing'))).toEqual([closedHand1]);
  });

  it('appends the current hand once it is in scoring (not yet closed)', () => {
    const h = effectiveScoreHistory(snap('scoring'));
    expect(h).toHaveLength(2);
    expect(h[1].hand_number).toBe(2);
    expect(h[1].closed_at).toBeNull();
    expect(h[1].scores).toEqual(currentScores);
  });

  it('does not double-count a closed current hand (finished room)', () => {
    const closedHand2 = { hand_number: 2, closed_at: 'x', scores: currentScores };
    const h = effectiveScoreHistory(snap('closed', [closedHand1, closedHand2] as any));
    expect(h).toHaveLength(2);
  });

  it('does not append when scoring hand already appears in history', () => {
    const dup = { hand_number: 2, closed_at: null, scores: currentScores };
    const h = effectiveScoreHistory(snap('scoring', [closedHand1, dup] as any));
    expect(h).toHaveLength(2);
  });
});
