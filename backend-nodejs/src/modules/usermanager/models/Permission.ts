import { Document, model, Schema } from "mongoose";

export interface IPermission extends Document {
    codename: string;
    name: string;
    contentType: string;
    createdAt: Date;
    updatedAt: Date;
}

const permissionSchema = new Schema<IPermission>({
    codename: { type: String, required: true, unique: true }, // unique: true automatically creates the index
    name: { type: String, required: true },
    contentType: { type: String, required: true, index: true }
},
    { timestamps: true }
);

// toJSON transform: map _id to id
permissionSchema.set('toJSON', {
    transform: (_doc, ret: Record<string, any>) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
    },
});

export const Permission = model<IPermission>('Permission', permissionSchema);