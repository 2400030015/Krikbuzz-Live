import { QueryClient } from '@tanstack/react-query';
import {
  AskResponseSchema,
  AuthResponseSchema,
  DiagnosticsSchema,
  GoogleConfigSchema,
  MatchSnapshotSchema,
  ChatListSchema,
  ChatResponseSchema,
  LeaderboardResponseSchema,
  MyPredictionsResponseSchema,
  PredictionResponseSchema,
  OkResponseSchema,
  PushKeyResponseSchema,
  ScorecardSchema,
  SimulateResponseSchema,
  SummaryResponseSchema,
  type AskBody,
  type ChatBody,
  type LoginBody,
  type PredictionBody,
  type SignupBody,
  type SimulateBody,
} from '@krikbuzz/shared';
import { ApiError, api } from './api';

export const keys = {
  scorecard: ['scorecard'],
  leaderboard: ['leaderboard'],
  myPredictions: ['my-predictions'],
  summary: ['summary'],
  pushKey: ['push-key'],
} as const;

export const queryClient = new QueryClient({
  defaultOptions: {
    // Try even when the browser says it is offline, so every screen can say what is wrong.
    mutations: { networkMode: 'always' },
    queries: {
      networkMode: 'always',
      staleTime: 30_000,
      retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status >= 400),
      retryDelay: (n) => 1_000 * 2 ** n,
    },
  },
});

const match = (id: string, suffix: string) => `/api/matches/${encodeURIComponent(id)}/${suffix}`;

export const getMatch = (id: string) =>
  api(`/api/matches/${encodeURIComponent(id)}`, MatchSnapshotSchema, { auth: false });
export const getScorecard = (id: string) =>
  api(match(id, 'scorecard'), ScorecardSchema, { auth: false });
export const getSummary = (id: string) =>
  api(match(id, 'summary'), SummaryResponseSchema, { auth: false });
export const getPushKey = () => api('/api/push/key', PushKeyResponseSchema, { auth: false });
export const putPush = (method: 'POST' | 'DELETE', body: unknown) =>
  api('/api/push/subscriptions', OkResponseSchema, { method, body, auth: false });
export const getLeaderboard = (id: string) =>
  api(match(id, 'leaderboard'), LeaderboardResponseSchema);
export const getMyPredictions = (id: string) =>
  api(match(id, 'predictions/me'), MyPredictionsResponseSchema);
export const postPrediction = (id: string, body: PredictionBody) =>
  api(match(id, 'predictions'), PredictionResponseSchema, { method: 'POST', body });
export const postQuestion = (id: string, body: AskBody) =>
  api(match(id, 'ask'), AskResponseSchema, { method: 'POST', body });
export const postSimulate = (id: string, body: SimulateBody) =>
  api(match(id, 'simulate'), SimulateResponseSchema, { method: 'POST', body });
export const getDiagnostics = () => api('/api/admin/diagnostics', DiagnosticsSchema);
export const getChat = (id: string, search = '') =>
  api(match(id, `chat${search}`), ChatListSchema, { auth: false });
export const postChat = async (id: string, body: ChatBody, key: string) =>
  (
    await api(match(id, 'chat'), ChatResponseSchema, {
      method: 'POST',
      body,
      headers: { 'idempotency-key': key },
    })
  ).message;
export const postLogin = (body: LoginBody) =>
  api('/api/auth/login', AuthResponseSchema, { method: 'POST', body, auth: false });
export const postSignup = (body: SignupBody) =>
  api('/api/auth/signup', AuthResponseSchema, { method: 'POST', body, auth: false });
export const getGoogleConfig = () => api('/api/auth/google', GoogleConfigSchema, { auth: false });
export const postGoogle = (credential: string) =>
  api('/api/auth/google', AuthResponseSchema, {
    method: 'POST',
    body: { credential },
    auth: false,
  });
