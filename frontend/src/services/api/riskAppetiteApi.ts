import { baseApi } from './baseApi';
import { ENDPOINTS } from '@/constants/endpoints';
import type {
  RiskAnswer,
  RiskOption,
  RiskQuestion,
  ScoreCategoryInfo,
  StartAssessmentPayload,
  StartAssessmentResponse,
  SubmitAnswerParams,
  CompleteAssessmentParams,
  AssessmentResultResponse,
} from '@/definitions/riskAppetiteTypes';

type RawRecord = Record<string, unknown>;

function normalizeRiskOption(raw: RawRecord): RiskOption {
  return {
    id: (raw.id ?? '') as string | number,
    optionLetter: String(raw.optionLetter ?? raw.option_letter ?? ''),
    optionText: String(raw.optionText ?? raw.option_text ?? ''),
    points: Number(raw.points ?? 0),
  };
}

function normalizeRiskQuestion(raw: RawRecord): RiskQuestion {
  const rawOptions = Array.isArray(raw.options) ? (raw.options as RawRecord[]) : [];
  return {
    id: (raw.id ?? '') as string | number,
    questionText: String(raw.questionText ?? raw.question_text ?? ''),
    rationale: String(raw.rationale ?? ''),
    displayOrder: (raw.displayOrder ?? raw.display_order) as number | undefined,
    order: raw.order as number | undefined,
    options: rawOptions.map(normalizeRiskOption),
  };
}

function normalizeRiskAnswer(raw: RawRecord): RiskAnswer {
  return {
    questionId: (raw.questionId ?? raw.question_id ?? '') as string | number,
    optionId: (raw.optionId ?? raw.option_id ?? '') as string | number,
    points: raw.points as number | undefined,
    answeredAt: (raw.answeredAt ?? raw.answered_at) as string | Date | undefined,
  };
}

function normalizeScoreCategory(raw: unknown): ScoreCategoryInfo | null | undefined {
  if (raw === null || raw === undefined) return raw;
  const cat = raw as RawRecord;
  return {
    code: String(cat.code ?? ''),
    displayName: String(cat.displayName ?? cat.display_name ?? ''),
    minScore: Number(cat.minScore ?? cat.min_score ?? 0),
    maxScore: Number(cat.maxScore ?? cat.max_score ?? 0),
  };
}

function normalizeStartAssessment(raw: RawRecord): StartAssessmentResponse {
  const rawAnswers = Array.isArray(raw.answers) ? (raw.answers as RawRecord[]) : [];
  return {
    id: (raw.id ?? '') as string | number,
    clientId: (raw.clientId ?? raw.client_id ?? '') as string | number,
    status: raw.status as StartAssessmentResponse['status'],
    answers: rawAnswers.map(normalizeRiskAnswer),
  };
}

function normalizeAssessmentResult(raw: RawRecord): AssessmentResultResponse {
  return {
    id: (raw.id ?? '') as string | number,
    clientId: (raw.clientId ?? raw.client_id ?? '') as string | number,
    status: raw.status as AssessmentResultResponse['status'],
    totalScore: (raw.totalScore ?? raw.total_score) as number | undefined,
    scoreCategory: normalizeScoreCategory(raw.scoreCategory ?? raw.score_category),
    createdAt: String(raw.createdAt ?? raw.created_at ?? ''),
    completedAt: (raw.completedAt ?? raw.completed_at) as string | null | undefined,
  };
}

export const riskAppetiteApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getRiskQuestions: builder.query<RiskQuestion[], void>({
      query: () => ENDPOINTS.RISK_QUESTIONS,
      transformResponse: (response: RawRecord[]) => response.map(normalizeRiskQuestion),
    }),

    getLatestAssessment: builder.query<AssessmentResultResponse, string | number>({
      query: (clientId) => ENDPOINTS.RISK_ASSESSMENT_LATEST(clientId),
      transformResponse: (response: RawRecord) => normalizeAssessmentResult(response),
      providesTags: (_result, _error, clientId) => [
        { type: 'RiskAssessment', id: `CLIENT_${clientId}` },
      ],
    }),

    getAssessmentResult: builder.query<AssessmentResultResponse, string | number>({
      query: (raId) => ENDPOINTS.RISK_ASSESSMENT_RESULTS(raId),
      transformResponse: (response: RawRecord) => normalizeAssessmentResult(response),
      providesTags: (_result, _error, raId) => [
        { type: 'RiskAssessment', id: raId },
      ],
    }),

    startAssessment: builder.mutation<StartAssessmentResponse, StartAssessmentPayload>({
      query: (payload) => ({
        url: ENDPOINTS.RISK_ASSESSMENT_START,
        method: 'POST',
        body: payload,
      }),
      transformResponse: (response: RawRecord) => normalizeStartAssessment(response),
      invalidatesTags: (_result, _error, { clientId }) => [
        { type: 'RiskAssessment', id: `CLIENT_${clientId}` },
      ],
    }),

    submitAnswer: builder.mutation<{ message?: string }, SubmitAnswerParams>({
      query: ({ raId, questionId, optionId }) => ({
        url: ENDPOINTS.RISK_ASSESSMENT_SUBMIT(raId),
        method: 'POST',
        body: { questionId, optionId },
      }),
    }),

    completeAssessment: builder.mutation<AssessmentResultResponse, CompleteAssessmentParams>({
      query: ({ raId }) => ({
        url: ENDPOINTS.RISK_ASSESSMENT_COMPLETE(raId),
        method: 'POST',
      }),
      transformResponse: (response: RawRecord) => normalizeAssessmentResult(response),
      invalidatesTags: (result, _error, { raId }) => [
        { type: 'RiskAssessment', id: raId },
        ...(result?.clientId
          ? [{ type: 'RiskAssessment' as const, id: `CLIENT_${result.clientId}` }]
          : []),
      ],
    }),
  }),
});

export const {
  useGetRiskQuestionsQuery,
  useGetLatestAssessmentQuery,
  useGetAssessmentResultQuery,
  useStartAssessmentMutation,
  useSubmitAnswerMutation,
  useCompleteAssessmentMutation,
} = riskAppetiteApi;
