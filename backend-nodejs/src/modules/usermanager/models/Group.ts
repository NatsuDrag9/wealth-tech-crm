import { Document, model, Schema } from "mongoose";

export interface IGroup extends Document {
    name: string;
    description: string;
    createdAt: Date;
    updatedAt: Date;
}

const groupSchema = new Schema<IGroup>(
    {
        name: { type: String, required: true, unique: true, trim: true },
        description: { type: String, default: '' },
    },
    { timestamps: true }
);

// toJSON transform: map _id to id
groupSchema.set('toJSON', {
    transform: (_doc, ret: Record<string, any>) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
    },
});

export const Group = model<IGroup>('Group', groupSchema);