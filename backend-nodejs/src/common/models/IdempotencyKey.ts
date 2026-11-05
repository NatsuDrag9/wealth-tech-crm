import { Document, model, Schema, Types } from 'mongoose';

export enum IdempotencyStatus {
  PENDING = 'PENDING',
  RESOLVED = 'RESOLVED',
}

export interface IIdempotencyKey extends Document {
  _id: Types.ObjectId;
  key: string;
  userId?: Types.ObjectId | null;
  method: string;
  endpoint: string;
  requestHash: string;
  status: IdempotencyStatus;
  statusCode?: number | null;
  responseBody?: unknown;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencyKeySchema = new Schema<IIdempotencyKey>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    method: {
      type: String,
      required: true,
      uppercase: true,
    },
    endpoint: {
      type: String,
      required: true,
    },
    requestHash: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(IdempotencyStatus),
      default: IdempotencyStatus.PENDING,
      index: true,
    },
    statusCode: {
      type: Number,
      default: null,
    },
    responseBody: {
      type: Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id ? String(ret._id) : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// TTL Index: Automatically auto-evicts cached idempotency records after 24 hours (86,400 seconds)
idempotencyKeySchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

export const IdempotencyKey = model<IIdempotencyKey>('IdempotencyKey', idempotencyKeySchema);
