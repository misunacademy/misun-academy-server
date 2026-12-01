import { Schema, model, Types } from 'mongoose';
import { logger } from '../config/logger.js';
// UserModel import is needed so Mongoose registers the 'User' model before
// any populate('actor') call resolves the ref.
import '../modules/User/user.model.js';

export interface IAuditLog {
    actor?: Types.ObjectId | string | { _id: string; name: string; email: string; role?: string };
    actorRole?: string;
    action: string;
    targetType: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
    ip?: string;
    createdAt?: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
    {
        actor: { type: Schema.Types.ObjectId, ref: 'User' },
        actorRole: { type: String },
        action: { type: String, required: true, index: true },
        targetType: { type: String, required: true },
        targetId: { type: String, index: true },
        metadata: { type: Schema.Types.Mixed },
        ip: { type: String },
    },
    { timestamps: true }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });

export const AuditLogModel = model<IAuditLog>('AuditLog', auditLogSchema);

interface RecordAuditParams {
    actor?: string;
    actorRole?: string;
    action: string;
    targetType: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
    ip?: string;
}

export const recordAudit = async (params: RecordAuditParams): Promise<void> => {
    try {
        const { actor, ...rest } = params;
        // `actor` is a User ref, but cron/system paths pass a label ('system').
        // Writing a non-ObjectId into that path fails validation and silently
        // drops the audit row. The admin UI renders a missing actor as
        // "system", so labels are intentionally not persisted there.
        const actorId =
            typeof actor === 'string' && Types.ObjectId.isValid(actor)
                ? new Types.ObjectId(actor)
                : undefined;

        await AuditLogModel.create({
            ...rest,
            ...(actorId ? { actor: actorId } : {}),
        });
    } catch (error) {
        logger.error(error, 'Failed to write audit log entry');
    }
};
