import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import mongoose from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { createAdmin, createBatch, createCourse, createEnrollment, createPayment, createUser } from '../helpers/factories.js';
import { EnrollmentModel } from '../../modules/Enrollment/enrollment.model.js';
import { LessonProgressModel } from '../../modules/Progress/lessonProgress.model.js';
import { FunnelService, resolveRange } from '../../modules/Analytics/funnel.service.js';
import { EnrollmentStatus, LessonProgressStatus, Status } from '../../types/common.js';

beforeAll(async () => {
    await connectTestDB();
});
afterAll(async () => {
    await disconnectTestDB();
});
beforeEach(async () => {
    await clearTestDB();
});

const at = (iso: string) => new Date(iso);
let seq = 0;
const uid = () => `${Date.now()}-${++seq}`;

/** Create an enrollment and pin its createdAt (timestamps would overwrite it on create). */
async function enrollment(userId: mongoose.Types.ObjectId, batchId: mongoose.Types.ObjectId, createdAt: Date, fields: Record<string, unknown> = {}) {
    const e = await createEnrollment(userId, batchId, fields);
    await EnrollmentModel.collection.updateOne({ _id: e._id }, { $set: { createdAt } });
    return e;
}

const pay = (userId: mongoose.Types.ObjectId, batchId: mongoose.Types.ObjectId, enrollmentRef: mongoose.Types.ObjectId, status: Status, method = 'SSLCommerz') =>
    createPayment(userId, batchId, { enrollmentRef, status, method, transactionId: `TXN-${uid()}`, enrollmentId: undefined });

const progress = (enrollmentId: mongoose.Types.ObjectId, status: LessonProgressStatus, watchTime = 0) =>
    LessonProgressModel.create({ enrollmentId, lessonId: new mongoose.Types.ObjectId(), status, watchTime });

describe('resolveRange', () => {
    it('defaults to the last 30 days in Dhaka time', () => {
        const r = resolveRange({}, at('2026-03-10T20:00:00Z')); // 02:00 on 11 March in Dhaka
        expect(r.to).toBe('2026-03-11');
        expect(r.from).toBe('2026-02-10');
        expect(r.start.toISOString()).toBe('2026-02-09T18:00:00.000Z');
        expect(r.end.toISOString()).toBe('2026-03-11T18:00:00.000Z');
    });

    it('rejects reversed and overlong ranges', () => {
        expect(() => resolveRange({ from: '2026-02-01', to: '2026-01-01' })).toThrow();
        expect(() => resolveRange({ from: '2024-01-01', to: '2026-01-01' })).toThrow();
    });
});

describe('FunnelService.getFunnel', () => {
    it('counts each stage once per checkout and keeps admin grants out of the funnel', async () => {
        const admin = await createAdmin({ email: `a-${uid()}@x.test` });
        const course = await createCourse(admin._id as mongoose.Types.ObjectId, { title: 'Graphic Design', slug: `gd-${uid()}` });
        const other = await createCourse(admin._id as mongoose.Types.ObjectId, { title: 'Video Editing', slug: `ve-${uid()}` });
        const batch = await createBatch(course._id as mongoose.Types.ObjectId);
        const otherBatch = await createBatch(other._id as mongoose.Types.ObjectId);
        const u = async () => (await createUser({ email: `u-${uid()}@x.test` }))._id as mongoose.Types.ObjectId;
        const day = at('2026-01-10T06:00:00Z');

        // 1. Abandoned: checkout only, payment still pending.
        const e1 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.PaymentPending });
        await pay(e1.userId, batch._id, e1._id, Status.Pending);
        // 2. Manual payment waiting for review.
        const e2 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.PaymentPending });
        await pay(e2.userId, batch._id, e2._id, Status.Review, 'PhonePay');
        // 3. Gateway failure.
        const e3 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.PaymentFailed });
        await pay(e3.userId, batch._id, e3._id, Status.Failed);
        // 4. Paid, never opened a lesson (enrolled 2h after checkout).
        const e4 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.Active, enrolledAt: new Date(day.getTime() + 2 * 3600e3) });
        await pay(e4.userId, batch._id, e4._id, Status.Success);
        // 5. Paid, watched part of a lesson (4h).
        const e5 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.Active, enrolledAt: new Date(day.getTime() + 4 * 3600e3) });
        await pay(e5.userId, batch._id, e5._id, Status.Success, 'PhonePay');
        await progress(e5._id, LessonProgressStatus.InProgress, 120);
        // 6. Paid, finished the course and got a certificate (6h), on the other course.
        const day6 = at('2026-01-12T06:00:00Z');
        const e6 = await enrollment(await u(), otherBatch._id, day6, {
            status: EnrollmentStatus.Completed,
            enrolledAt: new Date(day6.getTime() + 6 * 3600e3),
            completedAt: new Date(),
            certificateIssued: true,
        });
        await pay(e6.userId, otherBatch._id, e6._id, Status.Success);
        await progress(e6._id, LessonProgressStatus.Completed, 600);
        await progress(e6._id, LessonProgressStatus.Completed, 600);
        // Granted access (perk, special, complimentary): not checkouts.
        await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.Active, enrolledAt: day, grantedViaPerk: true });
        await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.Active, enrolledAt: day, accessType: 'special' });
        const g3 = await enrollment(await u(), batch._id, day, { status: EnrollmentStatus.Active, enrolledAt: day });
        await pay(g3.userId, batch._id, g3._id, Status.Success, 'complimentary');
        // Outside the range.
        await enrollment(await u(), batch._id, at('2025-12-01T06:00:00Z'), { status: EnrollmentStatus.PaymentPending });

        const r = await FunnelService.getFunnel({ from: '2026-01-01', to: '2026-01-31' });
        expect(Object.fromEntries(r.stages.map((s) => [s.key, s.count]))).toEqual({
            checkout: 6,
            paymentSent: 4, // review + 3 paid
            enrolled: 3,
            startedLearning: 2,
            finishedLesson: 1,
            completed: 1,
            certified: 1,
        });
        expect(r.granted).toBe(3);
        expect(r.notEnrolled).toEqual({ inReview: 1, awaitingPayment: 1, failed: 1, expired: 0, other: 0 });
        expect(r.paidMethods).toEqual(
            expect.arrayContaining([
                { method: 'SSLCommerz', count: 2 },
                { method: 'PhonePay', count: 1 },
            ])
        );
        expect(r.medianHoursToEnroll).toBe(4);
        expect(r.daily).toHaveLength(31);
        expect(r.daily.find((d) => d.date === '2026-01-10')).toEqual({ date: '2026-01-10', checkouts: 5, enrolled: 2 });
        expect(r.courses.map((c) => [c.title, c.checkouts, c.enrolled])).toEqual([
            ['Graphic Design', 5, 2],
            ['Video Editing', 1, 1],
        ]);

        const onlyOther = await FunnelService.getFunnel({ from: '2026-01-01', to: '2026-01-31', courseId: String(other._id) });
        expect(onlyOther.stages[0].count).toBe(1);
        const onlyBatch = await FunnelService.getFunnel({ from: '2026-01-01', to: '2026-01-31', batchId: String(batch._id) });
        expect(onlyBatch.stages[0].count).toBe(5);

        await expect(
            FunnelService.getFunnel({ from: '2026-01-01', to: '2026-01-31', courseId: String(other._id), batchId: String(batch._id) })
        ).rejects.toThrow('another course');
    });

    it('returns zeros for an empty range', async () => {
        const r = await FunnelService.getFunnel({ from: '2026-01-01', to: '2026-01-07' });
        expect(r.stages.every((s) => s.count === 0)).toBe(true);
        expect(r.medianHoursToEnroll).toBeNull();
        expect(r.daily.map((d) => d.date)).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07']);
    });

    it('lists courses with their batches for the filters', async () => {
        const admin = await createAdmin({ email: `a-${uid()}@x.test` });
        const course = await createCourse(admin._id as mongoose.Types.ObjectId, { slug: `c-${uid()}` });
        await createBatch(course._id as mongoose.Types.ObjectId, { batchNumber: 1 });
        await createBatch(course._id as mongoose.Types.ObjectId, { batchNumber: 2, title: 'Batch 2' });
        const opts = await FunnelService.getFilterOptions();
        expect(opts).toHaveLength(1);
        expect(opts[0].batches.map((b) => b.batchNumber)).toEqual([2, 1]);
    });
});
