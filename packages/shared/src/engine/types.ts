/**
 * Cricket engine types (plan §7.4–§7.5). Only simulated facts exist: runs, extras,
 * wicket kind, dismissed player and fielder. Shot type, line, length and field position
 * are never simulated, so nothing downstream may mention them (§12.3).
 */

export type ExtraType = 'none' | 'wide' | 'no_ball' | 'bye' | 'leg_bye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped';
export type BowlType = 'pace' | 'spin';
export type InningsEndReason = 'all_out' | 'overs' | 'target';

export const OVERS_PER_INNINGS = 20;
export const BALLS_PER_OVER = 6;
export const MAX_LEGAL_BALLS = OVERS_PER_INNINGS * BALLS_PER_OVER;
export const MAX_OVERS_PER_BOWLER = 4;
export const MAX_WICKETS = 10;

export interface EnginePlayer {
  id: string;
  /** 1–11. */
  battingOrder: number;
  /** 1–100. */
  batSkill: number;
  /** 0 = does not bowl; 1–100 otherwise. */
  bowlSkill: number;
  bowlType: BowlType | null;
  isKeeper: boolean;
}

export interface EngineTeam {
  id: string;
  /** Exactly 11 players. */
  players: readonly EnginePlayer[];
}

export interface DeliveryWicket {
  kind: WicketKind;
  dismissed: 'striker' | 'non_striker';
  /** Catcher, run-out fielder or keeper; null for bowled and lbw. */
  fielderId: string | null;
}

/** One delivery as simulated (or forced by an admin). */
export interface DeliveryOutcome {
  /** Runs off the bat: 0, 1, 2, 3, 4 or 6. Always 0 for wides, byes and leg-byes. */
  runsBat: number;
  extraType: ExtraType;
  /** Wide: 1 + runs taken (1, 2 or 5); no-ball: 1; bye/leg-bye: 1–4; none: 0. */
  extraRuns: number;
  wicket: DeliveryWicket | null;
}

export interface BatterStats {
  playerId: string;
  position: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dots: number;
  isOut: boolean;
  dismissalKind: WicketKind | null;
  dismissedByBowlerId: string | null;
  /** 1-based delivery index within the innings (mapped to a seq by the caller). */
  outAtDelivery: number | null;
}

export interface BowlerStats {
  playerId: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
  dots: number;
  maidens: number;
  fours: number;
  sixes: number;
}

export interface InningsState {
  inningsNo: 1 | 2;
  battingTeamId: string;
  bowlingTeamId: string;
  /** Batting team player ids in batting order (index 0 = opener 1). */
  battingLineup: readonly string[];
  /** Innings 2 only. */
  target: number | null;
  status: 'live' | 'completed';
  endReason: InningsEndReason | null;
  runs: number;
  wickets: number;
  legalBalls: number;
  /** Deliveries bowled so far, legal or not. */
  deliveryIndex: number;
  strikerId: string | null;
  nonStrikerId: string | null;
  /** null between overs until selectNextBowler runs. */
  currentBowlerId: string | null;
  previousOverBowlerId: string | null;
  /** Batting order (1-based) of the next batter in. */
  nextBattingOrder: number;
  freeHitPending: boolean;
  partnershipRuns: number;
  partnershipBalls: number;
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  /** Deliveries in the current over so far. */
  overDeliveries: number;
  /** Runs charged to the bowler in the current over (for maidens). */
  overConceded: number;
  batting: Readonly<Record<string, BatterStats>>;
  bowling: Readonly<Record<string, BowlerStats>>;
}

/** Every column of a `balls` row the engine decides (stream, seq and ids are added by the caller). */
export interface BallFacts {
  inningsNo: 1 | 2;
  /** 1-based delivery index within the innings. */
  deliveryIndex: number;
  overIndex: number;
  ballInOver: number;
  deliveryInOver: number;
  batterId: string;
  nonStrikerId: string;
  bowlerId: string;
  runsBat: number;
  extraType: ExtraType;
  extraRuns: number;
  totalRuns: number;
  isLegal: boolean;
  isFreeHit: boolean;
  isWicket: boolean;
  wicketKind: WicketKind | null;
  dismissedId: string | null;
  fielderId: string | null;
  bowlerCredited: boolean;
  teamRunsAfter: number;
  teamWicketsAfter: number;
  teamLegalBallsAfter: number;
  batterRunsAfter: number;
  batterBallsAfter: number;
  bowlerRunsAfter: number;
  bowlerWicketsAfter: number;
  bowlerLegalBallsAfter: number;
  target: number | null;
  outcomeCode: string;
}

/** Scorecard rows changed by one delivery, as after-values to upsert. */
export interface StatDelta {
  batters: BatterStats[];
  bowler: BowlerStats;
}

export interface DeliveryResult {
  state: InningsState;
  ball: BallFacts;
  delta: StatDelta;
  /** The 6th legal ball of an over was bowled. */
  overCompleted: boolean;
  inningsEnded: boolean;
}

export type MatchResult =
  | { kind: 'runs'; winnerTeamId: string; margin: number }
  | { kind: 'wickets'; winnerTeamId: string; margin: number }
  | { kind: 'tie'; winnerTeamId: null; margin: null };

export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}
