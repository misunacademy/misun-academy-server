import mongoose from 'mongoose';
import { EnrollmentModel } from '../modules/Enrollment/enrollment.model.js';
import { EnrollmentStatus } from '../types/common.js';
import { logger } from '../config/logger.js';

/**
 * Keep the `(userId, batchId)` enrollment index aligned with the schema.
 *
 * The schema moved from a plain `unique` index to a *partial* unique index
 * (terminal attempts such as `payment-failed` / `expired` are excluded) so a
 * learner can retry checkout after a failed payment. MongoDB does not update an
 * existing index in place: a database created before that change keeps the old
 * strict index, and Mongoose's automatic index build then fails silently with
 * `IndexOptionsConflict`. The stale index makes every retry (which historically
 * inserted a new enrollment row) fail with E11000 — the
 * "You already have an open enrollment for this batch" error.
 *
 * This reconciliation is idempotent and safe to run on every boot: it only acts
 * when the installed index differs, and never drops the index while duplicate
 * live rows exist (that would hide a real data problem). Retry paths no longer
 * insert duplicate rows at all (see EnrollmentService.initiateEnrollment), so
 * this is the permanent, schema-level fix.
 */

export const ENROLLMENT_BATCH_INDEX_NAME = 'userId_1_batchId_1';

// Must stay in sync with the partialFilterExpression in enrollment.model.ts.
export const ENROLLMENT_UNIQUE_STATUSES = [
    EnrollmentStatus.Pending,
    EnrollmentStatus.PaymentPending,
    EnrollmentStatus.Active,
    EnrollmentStatus.Completed,
    EnrollmentStatus.Suspended,
];

export type EnrollmentIndexResult =
    | { status: 'ok' }
    | { status: 'migrated' }
    | { status: 'blocked'; duplicateGroups: unknown[] };

const hasExpectedPartialFilter = (partialFilterExpression: unknown): boolean => {
    if (!partialFilterExpression || typeof partialFilterExpression !== 'object') {
        return false;
    }
    const statusFilter = (partialFilterExpression as { status?: { $in?: unknown } }).status;
    const statuses = statusFilter && typeof statusFilter === 'object'
        ? (statusFilter as { $in?: unknown }).$in
        : undefined;

    if (!Array.isArray(statuses) || statuses.length !== ENROLLMENT_UNIQUE_STATUSES.length) {
        return false;
    }

    const installed = new Set(statuses.map(String));
    return ENROLLMENT_UNIQUE_STATUSES.every((status) => installed.has(String(status)));
};

const findDuplicateLiveGroups = async (): Promise<unknown[]> => {
    return EnrollmentModel.aggregate([
        { $match: { status: { $in: ENROLLMENT_UNIQUE_STATUSES } } },
        {
            $group: {
                _id: { userId: '$userId', batchId: '$batchId' },
                count: { $sum: 1 },
                enrollmentIds: { $push: '$_id' },
            },
        },
        { $match: { count: { $gt: 1 } } },
        { $limit: 20 },
    ]);
};

const isMongoErrorCode = (error: unknown, codes: number[]): boolean =>
    Boolean(error) && typeof error === 'object' && codes.includes(Number((error as { code?: unknown }).code));

export const reconcileEnrollmentRetryIndex = async (): Promise<EnrollmentIndexResult> => {
    if (mongoose.connection.readyState !== 1) {
        return { status: 'ok' };
    }

    const collection = EnrollmentModel.collection;
    let indexes: Awaited<ReturnType<typeof collection.indexes>> = [];
    try {
        indexes = await collection.indexes();
    } catch (error) {
        // Fresh deployment: the collection does not exist yet. createIndex
        // below creates it implicitly.
        if (!isMongoErrorCode(error, [26 /* NamespaceNotFound */])) {
            throw error;
        }
    }

    const currentIndex = indexes.find((index) => index.name === ENROLLMENT_BATCH_INDEX_NAME);
    const expectedOptions = {
        name: ENROLLMENT_BATCH_INDEX_NAME,
        unique: true,
        partialFilterExpression: { status: { $in: ENROLLMENT_UNIQUE_STATUSES } },
    };

    if (currentIndex) {
        const isUpToDate =
            currentIndex.unique === true &&
            hasExpectedPartialFilter(currentIndex.partialFilterExpression);
        if (isUpToDate) {
            return { status: 'ok' };
        }

        // Legacy strict index: a terminal row still occupies the unique slot.
        // Refuse to drop it if the collection already holds duplicate live
        // rows for the same learner+batch — that needs a human/data fix first.
        const duplicateGroups = await findDuplicateLiveGroups();
        if (duplicateGroups.length > 0) {
            logger.error(
                {
                    event: 'enrollment.index_blocked',
                    index: ENROLLMENT_BATCH_INDEX_NAME,
                    duplicateGroups,
                },
                'Enrollment retry index cannot be installed: duplicate live enrollments exist for the same learner+batch. Resolve these rows, then run `npm run migrate:enrollmentRetryIndex`.'
            );
            return { status: 'blocked', duplicateGroups };
        }

        logger.warn(
            {
                event: 'enrollment.index_stale',
                index: ENROLLMENT_BATCH_INDEX_NAME,
                partialFilterExpression: currentIndex.partialFilterExpression ?? null,
            },
            'Replacing legacy strict (userId, batchId) enrollment index with the partial unique index'
        );

        try {
            await collection.dropIndex(ENROLLMENT_BATCH_INDEX_NAME);
        } catch (error) {
            // Another instance may have migrated it first.
            if (!isMongoErrorCode(error, [27 /* IndexNotFound */])) {
                throw error;
            }
        }

        try {
            await collection.createIndex(
                { userId: 1, batchId: 1 },
                expectedOptions
            );
        } catch (error) {
            // A concurrent boot created it with the same options: fine.
            if (!isMongoErrorCode(error, [85 /* IndexOptionsConflict */, 86 /* IndexKeySpecsConflict */])) {
                throw error;
            }
        }

        return { status: 'migrated' };
    }

    await collection.createIndex({ userId: 1, batchId: 1 }, expectedOptions);
    return { status: 'migrated' };
};

/**
 * Boot-time wrapper: never let index maintenance block or crash the server.
 * Index/privilege problems are logged and retried on the next cold start; the
 * enrollment retry path itself is index-agnostic (it reuses rows).
 */
export const ensureEnrollmentRetryIndex = async (): Promise<void> => {
    try {
        const result = await reconcileEnrollmentRetryIndex();
        if (result.status === 'migrated') {
            logger.info('Enrollment retry index migrated to partial unique index');
        }
    } catch (error) {
        logger.error(error, 'Enrollment retry index reconciliation failed (non-fatal)');
    }
};
