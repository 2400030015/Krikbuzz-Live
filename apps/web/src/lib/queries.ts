import { QueryClient } from '@tanstack/react-query';
import {
  AskResponseSchema,
  AuthResponseSchema,
  LeaderboardResponseSchema,
  MyPredictionsResponseSchema,
  PredictionResponseSchema,
  ScorecardSchema,
  type AskBody,
  type LoginBody,
  type PredictionBody,
  type SignupBody,
} from '@krikbuzz/shared';
import { ApiError, api } from './api';

export const keys = {
  scorecard: ['scorecard'],
  leaderboard: ['leaderboard'],
  myPredictions: ['my-predictions'],
} as const;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status >= 400),
      retryDelay: (n) => 1_000 * 2 ** n,
    },
  },
});

const match = (id: string, suffix: string) => `/api/matches/${encodeURIComponent(id)}/${suffix}`;

export const getScorecard = (id: string) =>
  api(match(id, 'scorecard'), ScorecardSchema, { auth: false });
export const getLeaderboard = (id: string) =>
  api(match(id, 'leaderboard'), LeaderboardResponseSchema);
export const getMyPredictions = (id: string) =>
  api(match(id, 'predictions/me'), MyPredictionsResponseSchema);
export const postPrediction = (id: string, body: PredictionBody) =>
  api(match(id, 'predictions'), PredictionResponseSchema, { method: 'POST', body });
export const postQuestion = (id: string, body: AskBody) =>
  api(match(id, 'ask'), AskResponseSchema, { method: 'POST', body });
export const postLogin = (body: LoginBody) =>
  api('/api/auth/login', AuthResponseSchema, { method: 'POST', body, auth: false });
export const postSignup = (body: SignupBody) =>
  api('/api/auth/signup', AuthResponseSchema, { method: 'POST', body, auth: false });
