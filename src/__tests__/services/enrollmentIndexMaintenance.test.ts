import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { createUser, createAdmin, createCourse, createBatch, createEnrollment } from '../helpers/factories.js';
import { EnrollmentModel } from '../../modules/Enrollment/enrollment.model.js';
import { EnrollmentStatus } from '../../types/common.js';
import {
  ENROLLMENT_BATCH_INDEX_NAME,
  ENROLLMENT_UNIQUE_STATUSES,
  reconcileEnrollmentRetryIndex,
} from '../../utils/enrollmentIndexMaintenance.js';

const INDEX_NAME = ENROLLMENT_BATCH_INDEX_NAME;

const dropEnrollmentBatchIndex = async () => {
  try {
    await EnrollmentModel.collection.dropIndex(INDEX_NAME);
  } catch {
    // Index may not exist
  }
};

const createPartialIndex = async () => {
  await EnrollmentModel.collection.createIndex(
    { userId: 1, batchId: 1 },
    {
      name: INDEX_NAME,
      unique: true,
      partialFilterExpression: { status: { $in: ENROLLMENT_UNIQUE_STATUSES } },
    }
  );
};

beforeAll(async () => {
  await connectTestDB();
});

afterAll(async () => {
  await disconnectTestDB();
});

beforeEach(async () => {
  await clearTestDB();
  await dropEnrollmentBatchIndex();
  await createPartialIndex();
});

describe('reconcileEnrollmentRetryIndex', () => {
  it('leaves an up-to-date partial unique index alone', async () => {
    const result = await reconcileEnrollmentRetryIndex();
    expect(result.status).toBe('ok');

    const index = (await EnrollmentModel.collection.indexes()).find((row) => row.name === INDEX_NAME);
    expect(index?.unique).toBe(true);
    expect(index?.partialFilterExpression).toBeDefined();
  });

  it('replaces the legacy strict (userId, batchId) unique index', async () => {
    await dropEnrollmentBatchIndex();
    await EnrollmentModel.collection.createIndex(
      { userId: 1, batchId: 1 },
      { name: INDEX_NAME, unique: true }
    );

    const result = await reconcileEnrollmentRetryIndex();
    expect(result.status).toBe('migrated');

    const index = (await EnrollmentModel.collection.indexes()).find((row) => row.name === INDEX_NAME);
    expect(index?.unique).toBe(true);
    expect(index?.partialFilterExpression).toEqual({
      status: { $in: ENROLLMENT_UNIQUE_STATUSES },
    });
  });

  it('refuses to migrate when duplicate live rows exist', async () => {
    // Simulate bad data: the legacy index was dropped historically and two
    // live rows were created for the same learner+batch.
    await dropEnrollmentBatchIndex();

    const user = await createUser();
    const admin = await createAdmin();
    const course = await createCourse(admin._id);
    const batch = await createBatch(course._id);

    await createEnrollment(user._id, batch._id, { status: EnrollmentStatus.PaymentPending });
    await createEnrollment(user._id, batch._id, { status: EnrollmentStatus.PaymentPending });

    // A stale, non-unique index with the schema name is treated as legacy.
    await EnrollmentModel.collection.createIndex(
      { userId: 1, batchId: 1 },
      { name: INDEX_NAME }
    );

    const result = await reconcileEnrollmentRetryIndex();
    expect(result.status).toBe('blocked');
    expect(result.status === 'blocked' && result.duplicateGroups.length).toBeGreaterThan(0);

    // The stale index is left in place so operators can see/remediate it.
    const index = (await EnrollmentModel.collection.indexes()).find((row) => row.name === INDEX_NAME);
    expect(index?.unique).toBeUndefined();
  });
});
