import {
  BallDTOSchema,
  MatchSnapshotSchema,
  ScorecardSchema,
  type Scorecard,
} from '@krikbuzz/shared';
import { MATCH_ID } from './match-id';
import { fromSnapshot, prependHistory, type MatchState } from './model';

/** The last match seen on this device, so the scorecard still opens without a connection. */
const KEY = `krikbuzz.saved.${MATCH_ID}`;
const BALLS = 36;

export interface Saved {
  at: number;
  match: MatchState;
  scorecard: Scorecard | null;
}

export function save(at: number, match: MatchState, scorecard: Scorecard | null): void {
  try {
    const { board, feed } = match;
    localStorage.setItem(KEY, JSON.stringify({ at, board, feed: feed.slice(-BALLS), scorecard }));
  } catch {
    // Storage is full or turned off: the site works the same, just not offline.
  }
}

export function loadSaved(): Saved | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<string, unknown> | null;
    if (raw === null || typeof raw.at !== 'number') return null;
    const at = raw.at;
    const board = MatchSnapshotSchema.parse(raw.board);
    const feed = BallDTOSchema.array().parse(raw.feed);
    const scorecard = raw.scorecard === null ? null : ScorecardSchema.parse(raw.scorecard);
    const start = { ...fromSnapshot(board), feedSeq: feed.at(-1)?.seq ?? board.asOfSeq };
    return { at, match: { ...prependHistory(start, feed), eligible: null }, scorecard };
  } catch {
    return null;
  }
}
