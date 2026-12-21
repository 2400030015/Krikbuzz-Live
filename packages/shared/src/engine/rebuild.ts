/**
 * Projection rebuild (plan P3-T09): replays stored balls through the engine and checks
 * each replayed row against the stored one. Used by tests and `rebuild-scorecard`.
 */
import { applyDelivery, startInnings, type StartInningsInput } from './rules.js';
import { EngineError, type BallFacts, type DeliveryOutcome, type InningsState } from './types.js';

export function outcomeFromBall(ball: BallFacts): DeliveryOutcome {
  return {
    runsBat: ball.runsBat,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    wicket:
      ball.wicketKind === null
        ? null
        : {
            kind: ball.wicketKind,
            dismissed: ball.dismissedId === ball.batterId ? 'striker' : 'non_striker',
            fielderId: ball.fielderId,
          },
  };
}

const COMPARED: readonly (keyof BallFacts)[] = [
  'inningsNo',
  'deliveryIndex',
  'overIndex',
  'ballInOver',
  'deliveryInOver',
  'batterId',
  'nonStrikerId',
  'bowlerId',
  'totalRuns',
  'isLegal',
  'isFreeHit',
  'isWicket',
  'dismissedId',
  'bowlerCredited',
  'teamRunsAfter',
  'teamWicketsAfter',
  'teamLegalBallsAfter',
  'batterRunsAfter',
  'batterBallsAfter',
  'bowlerRunsAfter',
  'bowlerWicketsAfter',
  'bowlerLegalBallsAfter',
  'target',
  'outcomeCode',
];

/**
 * Rebuilds an innings from its balls in delivery order. The bowler of each over is taken
 * from the stored rows. Throws EngineError('REBUILD_MISMATCH') if any stored fact
 * disagrees with the replay.
 */
export function rebuildInnings(
  input: StartInningsInput,
  balls: readonly BallFacts[],
): InningsState {
  let state = startInnings(input);
  for (const stored of balls) {
    if (state.currentBowlerId === null && state.status === 'live') {
      state = { ...state, currentBowlerId: stored.bowlerId };
    }
    const { ball, state: after } = applyDelivery(state, outcomeFromBall(stored));
    for (const key of COMPARED) {
      if (ball[key] !== stored[key]) {
        throw new EngineError(
          'REBUILD_MISMATCH',
          `delivery ${String(stored.deliveryIndex)}: ${key} replayed ${String(ball[key])}, stored ${String(stored[key])}`,
        );
      }
    }
    state = after;
  }
  return state;
}
