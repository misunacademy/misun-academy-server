import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import mongoose from 'mongoose';
import { connectTestDB, disconnectTestDB, clearTestDB } from '../helpers/db.js';
import { createAdmin, createBatch, createCourse, createUser } from '../helpers/factories.js';
import { EnrollmentModel } from '../../modules/Enrollment/enrollment.model.js';
import { PaymentModel } from '../../modules/Payment/payment.model.js';
import { BootcampPurchaseModel } from '../../modules/Bootcamp/bootcampPurchase.model.js';
import { DigitalProductOrderModel } from '../../modules/DigitalProduct/digitalProductOrder.model.js';
import { AuditLogModel } from '../../models/auditLog.model.js';
import { BulkReviewService, bulkReviewSchema } from '../../modules/BulkReview/bulkReview.service.js';
import { EnrollmentStatus, Status } from '../../types/common.js';

beforeAll(async () => {
    await connectTestDB();
});
afterAll(async () => {
    await disconnectTestDB();
});
beforeEach(async () => {
    await clearTestDB();
});

let seq = 0;
const uid = () => `${Date.now()}-${++seq}`;

describe('bulkReviewSchema', () => {
    const parse = (body: unknown, queue = 'course-payments') => bulkReviewSchema.safeParse({ params: { queue }, body });

    it('accepts a valid request and removes duplicate ids', () => {
        const r = parse({ ids: ['a', 'a', 'b'], decision: 'approve' });
        expect(r.success && r.data.body.ids).toEqual(['a', 'b']);
    });

    it('rejects unknown queues, empty or oversized selections and bad decisions', () => {
        expect(parse({ ids: ['a'], decision: 'approve' }, 'users').success).toBe(false);
        expect(parse({ ids: [], decision: 'approve' }).success).toBe(false);
        expect(parse({ ids: Array.from({ length: 51 }, (_, i) => `t${i}`), decision: 'approve' }).success).toBe(false);
        expect(parse({ ids: ['a'], decision: 'delete' }).success).toBe(false);
        expect(parse({ ids: ['a'], decision: 'reject', note: 'x'.repeat(501) }).success).toBe(false);
    });
});

describe('BulkReviewService', () => {
    it('approves course payments in review and skips everything else', async () => {
        const admin = await createAdmin({ email: `a-${uid()}@x.test` });
        const course = await createCourse(admin._id as mongoose.Types.ObjectId, { slug: `c-${uid()}` });
        const batch = await createBatch(course._id as mongoose.Types.ObjectId, { price: 5000 });

        const manual = async (status: Status, method = 'PhonePay') => {
            const user = await createUser({ email: `u-${uid()}@x.test` });
            const enrollment = await EnrollmentModel.create({ userId: user._id, batchId: batch._id, status: EnrollmentStatus.PaymentPending });
            const tran = `TXN-${uid()}`;
            await PaymentModel.create({
                userId: user._id,
                batchId: batch._id,
                enrollmentRef: enrollment._id,
                transactionId: tran,
                amount: 5000,
                status,
                method,
                expiresAt: new Date(Date.now() + 3600e3),
            });
            return { tran, enrollmentId: enrollment._id };
        };
        const a = await manual(Status.Review);
        const b = await manual(Status.Review);
        const done = await manual(Status.Success);
        const gateway = await manual(Status.Review, 'SSLCommerz');

        const r = await BulkReviewService.run(
            'course-payments',
            { ids: [a.tran, b.tran, done.tran, gateway.tran, 'TXN-missing'], decision: 'approve' },
            String(admin._id)
        );

        expect(r.succeeded).toEqual([a.tran, b.tran]);
        expect(r.skipped).toEqual([
            { id: done.tran, reason: 'Already success' },
            { id: gateway.tran, reason: 'Not a manual payment' },
            { id: 'TXN-missing', reason: 'Not found' },
        ]);
        expect(r.failed).toEqual([]);
        for (const e of [a, b]) {
            expect((await EnrollmentModel.findById(e.enrollmentId).lean())?.status).toBe(EnrollmentStatus.Active);
        }

        const audit = await AuditLogModel.findOne({ action: 'bulk_review.approve' }).lean();
        expect(audit?.targetType).toBe('course-payments');
        expect((audit?.metadata as { requested: number }).requested).toBe(5);
    });

    it('rejects manual bootcamp purchases with a note, never touching paid or gateway ones', async () => {
        const admin = await createAdmin({ email: `a-${uid()}@x.test` });
        const purchase = async (status: string, method: string) =>
            BootcampPurchaseModel.create({
                user: (await createUser({ email: `u-${uid()}@x.test` }))._id,
                bootcamp: new mongoose.Types.ObjectId(),
                amount: 500,
                method,
                transactionId: `BT-${uid()}`,
                status,
            });
        const p1 = await purchase('pending', 'PhonePe_Manual');
        const p2 = await purchase('pending', 'manual');
        const paid = await purchase('paid', 'PhonePe_Manual');
        const gateway = await purchase('pending', 'SSLCommerz');

        const ids = [p1, p2, paid, gateway].map((p) => String(p._id));
        const r = await BulkReviewService.run('bootcamp-purchases', { ids: [...ids, 'not-an-id'], decision: 'reject', note: 'Wrong amount' }, String(admin._id));

        expect(r.succeeded).toEqual([ids[0], ids[1]]);
        expect(r.skipped.map((s) => s.reason)).toEqual(['Already paid', 'Not a manual payment', 'Not found']);
        const after = await BootcampPurchaseModel.find({ _id: { $in: ids } }).lean();
        const status = Object.fromEntries(after.map((p) => [String(p._id), [p.status, p.adminNote]]));
        expect(status[ids[0]]).toEqual(['rejected', 'Wrong amount']);
        expect(status[ids[2]]).toEqual(['paid', undefined]);
        expect(status[ids[3]]).toEqual(['pending', undefined]);
    });

    it('approves pending PhonePe digital orders only', async () => {
        const admin = await createAdmin({ email: `a-${uid()}@x.test` });
        const order = (status: string, paymentMethod: string) =>
            DigitalProductOrderModel.create({
                orderNumber: `DP-${uid()}`,
                product: new mongoose.Types.ObjectId(),
                productSnapshot: { title: 'Preset', slug: 'preset', software: 'Lightroom' },
                customer: { name: 'Buyer', email: `b-${uid()}@x.test`, phone: '01700000000' },
                paymentMethod,
                currency: 'INR',
                amount: 299,
                transactionId: `T-${uid()}`,
                status,
                downloadToken: `tok-${uid()}`,
            });
        const o1 = await order('pending', 'PhonePe_Manual');
        const rejected = await order('rejected', 'PhonePe_Manual');
        const gateway = await order('pending', 'SSLCommerz');

        const r = await BulkReviewService.run(
            'digital-orders',
            { ids: [o1, rejected, gateway].map((o) => String(o._id)), decision: 'approve' },
            String(admin._id)
        );
        expect(r.succeeded).toEqual([String(o1._id)]);
        expect(r.skipped.map((s) => s.reason)).toEqual(['Already rejected', 'Not a manual payment']);
        expect((await DigitalProductOrderModel.findById(o1._id).lean())?.status).toBe('paid');
        expect((await DigitalProductOrderModel.findById(gateway._id).lean())?.status).toBe('pending');
    });
});
