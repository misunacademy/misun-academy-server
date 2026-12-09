import mongoose from 'mongoose';
import { AuditLogModel } from '../../models/auditLog.model.js';
import { UserModel } from '../User/user.model.js';

// Strict 24-hex check: mongoose's isValid() also accepts any 12-char string.
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

// Query allowlist: arbitrary keys (and $-operators, depending on the query
// parser) must never reach the Mongo filter.
const ALLOWED_STRING_FILTERS = ['action', 'targetType'] as const;

const toValidDate = (value?: string): Date | undefined => {
    if (!value) return undefined;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d;
};

const getAuditLogs = async (query: Record<string, string>) => {
    const page = Math.max(1, parseInt(query.page || '1', 10) || 1);
    const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(query.limit || String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT));

    const filter: Record<string, unknown> = {};

    for (const key of ALLOWED_STRING_FILTERS) {
        if (query[key]) filter[key] = query[key];
    }
    if (query.actor && mongoose.Types.ObjectId.isValid(query.actor)) {
        filter.actor = new mongoose.Types.ObjectId(query.actor);
    }

    const from = toValidDate(query.from);
    const to = toValidDate(query.to);
    if (from || to) {
        filter.createdAt = {} as Record<string, Date>;
        if (from) (filter.createdAt as Record<string, Date>).$gte = from;
        if (to) (filter.createdAt as Record<string, Date>).$lte = to;
    }

    const [rows, total] = await Promise.all([
        AuditLogModel.find(filter)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        AuditLogModel.countDocuments(filter),
    ]);

    // Resolve actors by hand instead of `.populate('actor')`. Rows written
    // before recordAudit() dropped label actors still hold `actor: "system"`;
    // populate casts every value to an ObjectId, so a single legacy row made
    // the whole list fail with a 400 CastError and the page never loaded.
    // Anything that isn't a real user id (or a since-deleted user) comes back
    // as `actor: null`, which the admin UI shows as "system".
    const actorIds = [
        ...new Set(
            rows
                .map((r) => (r.actor == null ? '' : String(r.actor)))
                .filter((id) => OBJECT_ID_RE.test(id))
        ),
    ];
    const users = actorIds.length
        ? await UserModel.find({ _id: { $in: actorIds } })
              .select('name email role')
              .lean()
        : [];
    const usersById = new Map(users.map((u) => [String(u._id), u]));

    const items = rows.map((row) => ({
        ...row,
        actor: (row.actor != null && usersById.get(String(row.actor))) || null,
    }));

    return {
        items,
        meta: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
        },
    };
};

export const AuditLogService = {
    getAuditLogs,
};
