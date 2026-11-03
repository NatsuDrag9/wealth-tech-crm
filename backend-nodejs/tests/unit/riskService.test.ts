import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Types } from 'mongoose';
import { RiskService } from '../../src/modules/riskappetite/services/RiskService';
import { Client } from '../../src/modules/customer/models/Client';
import { RiskAssessment } from '../../src/modules/riskappetite/models/RiskAssessment';
import { RiskQuestion } from '../../src/modules/riskappetite/models/RiskQuestion';
import { AppError } from '../../src/common/utils/AppError';
import { AssessmentStatus, ScoreCategoryCode } from '../../src/modules/riskappetite/enums/riskEnums';

describe('Risk Appetite Service (Lifecycle & Scoring)', () => {
  let riskService: RiskService;

  beforeEach(() => {
    vi.restoreAllMocks();
    riskService = new RiskService();
  });

  describe('startOrResumeAssessment', () => {
    it('should throw 404 if client does not exist', async () => {
      vi.spyOn(Client, 'findById').mockResolvedValue(null);

      await expect(riskService.startOrResumeAssessment('nonexistent_id')).rejects.toThrow(
        new AppError('Client not found', 404)
      );
    });

    it('should resume existing in-progress assessment if one exists', async () => {
      const clientId = new Types.ObjectId().toString();
      const existingId = new Types.ObjectId();

      vi.spyOn(Client, 'findById').mockResolvedValue({ _id: new Types.ObjectId(clientId) } as any);

      const mockAssessment = {
        _id: existingId,
        client: new Types.ObjectId(clientId),
        status: AssessmentStatus.IN_PROGRESS,
        answers: [],
      };

      vi.spyOn(RiskAssessment, 'findOneAndUpdate').mockResolvedValue(mockAssessment as any);

      const result = await riskService.startOrResumeAssessment(clientId);

      expect(RiskAssessment.findOneAndUpdate).toHaveBeenCalledWith(
        {
          client: new Types.ObjectId(clientId),
          status: AssessmentStatus.IN_PROGRESS,
        },
        {
          $setOnInsert: {
            client: new Types.ObjectId(clientId),
            status: AssessmentStatus.IN_PROGRESS,
            answers: [],
          },
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
        }
      );
      expect(result.id).toBe(existingId.toString());
      expect(result.status).toBe(AssessmentStatus.IN_PROGRESS);
    });

    it('should create new assessment via atomic upsert if no active in-progress assessment exists', async () => {
      const clientId = new Types.ObjectId().toString();
      const newId = new Types.ObjectId();

      vi.spyOn(Client, 'findById').mockResolvedValue({ _id: new Types.ObjectId(clientId) } as any);

      const createdAssessment = {
        _id: newId,
        client: new Types.ObjectId(clientId),
        status: AssessmentStatus.IN_PROGRESS,
        answers: [],
      };
      vi.spyOn(RiskAssessment, 'findOneAndUpdate').mockResolvedValue(createdAssessment as any);

      const result = await riskService.startOrResumeAssessment(clientId);

      expect(RiskAssessment.findOneAndUpdate).toHaveBeenCalled();
      expect(result.id).toBe(newId.toString());
    });

    it('should prevent race condition duplicates when concurrent start requests arrive', async () => {
      const clientId = new Types.ObjectId().toString();
      const existingId = new Types.ObjectId();

      vi.spyOn(Client, 'findById').mockResolvedValue({ _id: new Types.ObjectId(clientId) } as any);

      const mockAssessment = {
        _id: existingId,
        client: new Types.ObjectId(clientId),
        status: AssessmentStatus.IN_PROGRESS,
        answers: [],
      };

      // Both concurrent calls go through atomic findOneAndUpdate
      vi.spyOn(RiskAssessment, 'findOneAndUpdate').mockResolvedValue(mockAssessment as any);

      const [res1, res2] = await Promise.all([
        riskService.startOrResumeAssessment(clientId),
        riskService.startOrResumeAssessment(clientId),
      ]);

      expect(res1.id).toBe(existingId.toString());
      expect(res2.id).toBe(existingId.toString());
      expect(RiskAssessment.findOneAndUpdate).toHaveBeenCalledTimes(2);
    });
  });

  describe('submitAnswer', () => {
    it('should throw 409 if assessment is already completed', async () => {
      const raId = new Types.ObjectId().toString();
      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue({
        _id: new Types.ObjectId(raId),
        status: AssessmentStatus.COMPLETED,
      } as any);

      await expect(
        riskService.submitAnswer(raId, { questionId: new Types.ObjectId().toString(), optionId: new Types.ObjectId().toString() })
      ).rejects.toThrow(new AppError('Cannot submit answer for a completed assessment', 409));
    });

    it('should update existing answer atomically using positional operator $set', async () => {
      const raId = new Types.ObjectId().toString();
      const qId = new Types.ObjectId();
      const opt1Id = new Types.ObjectId();
      const opt2Id = new Types.ObjectId();

      const mockAssessment = {
        _id: new Types.ObjectId(raId),
        status: AssessmentStatus.IN_PROGRESS,
      };

      const mockQuestion = {
        _id: qId,
        options: [
          { _id: opt1Id, points: 2 },
          { _id: opt2Id, points: 5 },
        ],
      };

      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue(mockAssessment as any);
      vi.spyOn(RiskQuestion, 'findById').mockResolvedValue(mockQuestion as any);
      vi.spyOn(RiskAssessment, 'updateOne').mockResolvedValue({ matchedCount: 1, modifiedCount: 1 } as any);

      await riskService.submitAnswer(raId, {
        questionId: qId.toString(),
        optionId: opt2Id.toString(),
      });

      expect(RiskAssessment.updateOne).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(raId),
          status: AssessmentStatus.IN_PROGRESS,
          'answers.question': qId,
        },
        {
          $set: {
            'answers.$.selectedOption': opt2Id,
            'answers.$.points': 5,
            'answers.$.answeredAt': expect.any(Date),
          },
        }
      );
    });

    it('should atomically push new answer when question was not previously answered', async () => {
      const raId = new Types.ObjectId().toString();
      const qId = new Types.ObjectId();
      const optId = new Types.ObjectId();

      const mockAssessment = {
        _id: new Types.ObjectId(raId),
        status: AssessmentStatus.IN_PROGRESS,
      };

      const mockQuestion = {
        _id: qId,
        options: [{ _id: optId, points: 3 }],
      };

      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue(mockAssessment as any);
      vi.spyOn(RiskQuestion, 'findById').mockResolvedValue(mockQuestion as any);

      // First updateOne (positional $set) returns 0 matched; second updateOne ($push) returns 1 matched
      vi.spyOn(RiskAssessment, 'updateOne')
        .mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 } as any)
        .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 } as any);

      await riskService.submitAnswer(raId, {
        questionId: qId.toString(),
        optionId: optId.toString(),
      });

      expect(RiskAssessment.updateOne).toHaveBeenNthCalledWith(
        2,
        {
          _id: new Types.ObjectId(raId),
          status: AssessmentStatus.IN_PROGRESS,
          'answers.question': { $ne: qId },
        },
        {
          $push: {
            answers: {
              question: qId,
              selectedOption: optId,
              points: 3,
              answeredAt: expect.any(Date),
            },
          },
        }
      );
    });

    it('should throw 409 if assessment gets completed while submitting answer', async () => {
      const raId = new Types.ObjectId().toString();
      const qId = new Types.ObjectId();
      const optId = new Types.ObjectId();

      // Initially in progress when fetched
      vi.spyOn(RiskAssessment, 'findById')
        .mockResolvedValueOnce({ _id: new Types.ObjectId(raId), status: AssessmentStatus.IN_PROGRESS } as any)
        .mockResolvedValueOnce({ _id: new Types.ObjectId(raId), status: AssessmentStatus.COMPLETED } as any);

      vi.spyOn(RiskQuestion, 'findById').mockResolvedValue({
        _id: qId,
        options: [{ _id: optId, points: 3 }],
      } as any);

      // Both atomic updates match 0 because status changed to COMPLETED in DB
      vi.spyOn(RiskAssessment, 'updateOne').mockResolvedValue({ matchedCount: 0, modifiedCount: 0 } as any);

      await expect(
        riskService.submitAnswer(raId, { questionId: qId.toString(), optionId: optId.toString() })
      ).rejects.toThrow(new AppError('Cannot submit answer for a completed assessment', 409));
    });
  });

  describe('completeAssessment', () => {
    it('should throw 409 if assessment is already completed', async () => {
      const raId = new Types.ObjectId().toString();

      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue({
        _id: new Types.ObjectId(raId),
        status: AssessmentStatus.COMPLETED,
        answers: [],
      } as any);

      await expect(riskService.completeAssessment(raId)).rejects.toThrow(
        new AppError('Assessment is already completed and scored', 409)
      );
    });

    it('should throw 400 if not all questions have been answered', async () => {
      const raId = new Types.ObjectId().toString();

      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue({
        _id: new Types.ObjectId(raId),
        status: AssessmentStatus.IN_PROGRESS,
        answers: [{ question: new Types.ObjectId(), points: 3 }],
      } as any);

      vi.spyOn(RiskQuestion, 'countDocuments').mockResolvedValue(5 as any);

      await expect(riskService.completeAssessment(raId)).rejects.toThrow(
        /All 5 questions must be answered/
      );
    });

    it('should compute total score, set category, and mark status COMPLETED via atomic CAS findOneAndUpdate', async () => {
      const raId = new Types.ObjectId().toString();
      const clientId = new Types.ObjectId();

      const mockAssessment = {
        _id: new Types.ObjectId(raId),
        client: clientId,
        status: AssessmentStatus.IN_PROGRESS,
        answers: [
          { question: new Types.ObjectId(), points: 10 },
          { question: new Types.ObjectId(), points: 15 },
          { question: new Types.ObjectId(), points: 25 },
        ], // Total = 50 -> Moderate
      };

      const updatedAssessment = {
        ...mockAssessment,
        status: AssessmentStatus.COMPLETED,
        totalScore: 50,
        scoreCategory: { code: ScoreCategoryCode.MODERATE },
        completedAt: new Date(),
      };

      vi.spyOn(RiskAssessment, 'findById').mockResolvedValue(mockAssessment as any);
      vi.spyOn(RiskQuestion, 'countDocuments').mockResolvedValue(3 as any);
      vi.spyOn(RiskAssessment, 'findOneAndUpdate').mockResolvedValue(updatedAssessment as any);

      const result = await riskService.completeAssessment(raId);

      expect(RiskAssessment.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(raId),
          status: AssessmentStatus.IN_PROGRESS,
        },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: AssessmentStatus.COMPLETED,
            totalScore: 50,
          }),
        }),
        { new: true }
      );
      expect(result.status).toBe(AssessmentStatus.COMPLETED);
      expect(result.totalScore).toBe(50);
    });

    it('should prevent double finalization if another concurrent request completes it first (CAS check)', async () => {
      const raId = new Types.ObjectId().toString();

      const mockAssessment = {
        _id: new Types.ObjectId(raId),
        client: new Types.ObjectId(),
        status: AssessmentStatus.IN_PROGRESS,
        answers: [
          { question: new Types.ObjectId(), points: 10 },
        ],
      };

      vi.spyOn(RiskAssessment, 'findById')
        .mockResolvedValueOnce(mockAssessment as any) // initial check passes
        .mockResolvedValueOnce({ ...mockAssessment, status: AssessmentStatus.COMPLETED } as any); // fallback check finds completed

      vi.spyOn(RiskQuestion, 'countDocuments').mockResolvedValue(1 as any);
      // Atomic CAS fails because status was already transitioned to COMPLETED
      vi.spyOn(RiskAssessment, 'findOneAndUpdate').mockResolvedValue(null as any);

      await expect(riskService.completeAssessment(raId)).rejects.toThrow(
        new AppError('Assessment is already completed and scored', 409)
      );
    });
  });
});
