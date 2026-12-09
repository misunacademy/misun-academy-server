import { z } from 'zod';
import { recordAudit } from '../../models/auditLog.model.js';
import ApiError from '../../errors/ApiError.js';
import { PaymentModel } from '../Payment/payment.model.js';
import { PaymentService } from '../Payment/payment.service.js';
import { BootcampPurchaseModel } from '../Bootcamp/bootcampPurchase.model.js';
import { BootcampCatalogService } from '../Bootcamp/bootcampCatalog.service.js';
import { BootcampPurchaseStatus } from '../Bootcamp/bootcampCatalog.interface.js';
import { DigitalProductOrderModel } from '../DigitalProduct/digitalProductOrder.model.js';
import { DigitalProductService } from '../DigitalProduct/digitalProduct.service.js';
import { Status } from '../../types/common.js';

/*
 * Bulk approve / reject for the manual-payment review queues.
 *
 * Each item goes through the same single-item service the review dialogs use
 * (transactions, enrollment activation, emails, per-item audit entries), one
 * at a time. Only items that are still waiting for a manual review are
 * touched: the single-item services for bootcamp purchases and digital orders
 * don't check the current status, so a bulk run must never reach a paid,
 * rejected or gateway (SSLCommerz) order.
 */

export const BULK_QUEUES = ['course-payments', 'bootcamp-purchases', 'digital-orders'] as const;
export type BulkQueue = (typeof BULK_QUEUES)[number];
export const MAX_BULK_ITEMS = 50;

export const bulkReviewSchema = z.object({
    params: z.object({ queue: z.enum(BULK_QUEUES) }),
    body: z.object({
        ids: z
            .array(z.string().trim().min(1).max(100))
            .min(1, 'Select at least one item')
            .max(MAX_BULK_ITEMS, `Up to ${MAX_BULK_ITEMS} items at a time`)
            .transform((ids) => [...new Set(ids)]),
        decision: z.enum(['approve', 'reject']),
        note: z.string().trim().max(500).optional(),
    }),
});
export type BulkDecision = 'approve' | 'reject';

export interface BulkResult {
    queue: BulkQueue;
    decision: BulkDecision;
    succeeded: string[];
    skipped: { id: string; reason: string }[];
    failed: { id: string; message: string }[];
}

interface QueueHandler {
    /** Returns a skip reason per id, or null when the item may be reviewed. */
    eligibility(ids: string[]): Promise<Map<string, string | null>>;
    review(id: string, decision: BulkDecision, adminId: string, note?: string): Promise<unknown>;
}

const OBJECT_ID = /^[a-f\d]{24}$/i;
const NOT_FOUND = 'Not found';

async function byObjectIds<T extends { _id: unknown }>(ids: string[], find: (valid: string[]) => Promise<T[]>) {
    const valid = ids.filter((id) => OBJECT_ID.test(id));
    const docs = valid.length ? await find(valid) : [];
    return new Map(docs.map((d) => [String(d._id), d]));
}

const HANDLERS: Record<BulkQueue, QueueHandler> = {
    // Course enrollments paid by PhonePe: identified by transaction id, waiting in "review".
    'course-payments': {
        async eligibility(ids) {
            const docs = await PaymentModel.find({ transactionId: { $in: ids } }).select('transactionId status method').lean();
            const byId = new Map(docs.map((d) => [d.transactionId, d]));
            return new Map(
                ids.map((id) => {
                    const p = byId.get(id);
                    if (!p) return [id, NOT_FOUND];
                    if (p.method !== 'PhonePay') return [id, 'Not a manual payment'];
                    if (p.status !== Status.Review) return [id, `Already ${p.status}`];
                    return [id, null];
                })
            );
        },
        review: (id, decision, adminId) => PaymentService.verifyManualPayment(id, decision === 'approve', adminId),
    },
    'bootcamp-purchases': {
        async eligibility(ids) {
            const byId = await byObjectIds(ids, (valid) =>
                BootcampPurchaseModel.find({ _id: { $in: valid } }).select('status method').lean()
            );
            return new Map(
                ids.map((id) => {
                    const p = byId.get(id);
                    if (!p) return [id, NOT_FOUND];
                    if (p.method === 'SSLCommerz') return [id, 'Not a manual payment'];
                    if (p.status !== BootcampPurchaseStatus.Pending) return [id, `Already ${p.status}`];
                    return [id, null];
                })
            );
        },
        review: (id, decision, adminId, note) =>
            BootcampCatalogService.reviewBootcampPurchaseAdmin(id, adminId, {
                status: decision === 'approve' ? 'paid' : 'rejected',
                ...(note ? { adminNote: note } : {}),
            }),
    },
    'digital-orders': {
        async eligibility(ids) {
            const byId = await byObjectIds(ids, (valid) =>
                DigitalProductOrderModel.find({ _id: { $in: valid } }).select('status paymentMethod').lean()
            );
            return new Map(
                ids.map((id) => {
                    const o = byId.get(id);
                    if (!o) return [id, NOT_FOUND];
                    if (o.paymentMethod !== 'PhonePe_Manual') return [id, 'Not a manual payment'];
                    if (o.status !== 'pending') return [id, `Already ${o.status}`];
                    return [id, null];
                })
            );
        },
        review: (id, decision, adminId, note) =>
            DigitalProductService.reviewOrderAdmin(id, decision === 'approve' ? 'paid' : 'rejected', note, adminId),
    },
};

async function run(
    queue: BulkQueue,
    payload: { ids: string[]; decision: BulkDecision; note?: string },
    adminId: string
): Promise<BulkResult> {
    const handler = HANDLERS[queue];
    const result: BulkResult = { queue, decision: payload.decision, succeeded: [], skipped: [], failed: [] };
    const eligibility = await handler.eligibility(payload.ids);

    // Sequential on purpose: each review runs its own transaction and sends an
    // email, and enrollment activation must not race on batch capacity.
    for (const id of payload.ids) {
        const reason = eligibility.get(id);
        if (reason) {
            result.skipped.push({ id, reason });
            continue;
        }
        try {
            await handler.review(id, payload.decision, adminId, payload.note);
            result.succeeded.push(id);
        } catch (err) {
            result.failed.push({ id, message: err instanceof ApiError || err instanceof Error ? err.message : 'Unexpected error' });
        }
    }

    await recordAudit({
        actor: adminId,
        action: `bulk_review.${payload.decision}`,
        targetType: queue,
        metadata: {
            requested: payload.ids.length,
            succeeded: result.succeeded,
            skipped: result.skipped,
            failed: result.failed,
            ...(payload.note ? { note: payload.note } : {}),
        },
    });

    return result;
}

export const BulkReviewService = { run };
