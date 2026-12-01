import mongoose from 'mongoose';
import env from '../config/env.js';
import {
    reconcileEnrollmentRetryIndex,
} from '../utils/enrollmentIndexMaintenance.js';

/**
 * One-off (idempotent) migration for databases created before the enrollment
 * uniqueness index became partial. Safe to run repeatedly; the server also runs
 * the same reconciliation on boot (see ensureEnrollmentRetryIndex).
 */
const migrateEnrollmentRetryIndex = async () => {
    await mongoose.connect(env.MONGO_URI);

    try {
        const result = await reconcileEnrollmentRetryIndex();

        if (result.status === 'blocked') {
            throw new Error(
                `Cannot create retry index: ${result.duplicateGroups.length} duplicate live user/batch group(s) found. ` +
                `Resolve these records first: ${JSON.stringify(result.duplicateGroups)}`
            );
        }

        console.log(
            result.status === 'migrated'
                ? 'Enrollment retry index migration completed.'
                : 'Enrollment retry index is already configured.'
        );
    } finally {
        await mongoose.disconnect();
    }
};

migrateEnrollmentRetryIndex().catch((error) => {
    console.error('Enrollment retry index migration failed:', error);
    process.exitCode = 1;
});
