import { Types } from 'mongoose';
import { z } from 'zod';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../errors/ApiError.js';
import { EnrollmentModel } from '../Enrollment/enrollment.model.js';
import { BatchModel } from '../Batch/batch.model.js';
import { CourseModel } from '../Course/course.model.js';
import { EnrollmentStatus, LessonProgressStatus, Status } from '../../types/common.js';

/*
 * Course enrollment funnel.
 *
 * Cohort = enrollment rows whose checkout started (createdAt) in the range.
 * Every checkout creates one Enrollment row (retries reuse it), so each row is
 * one learner trying to buy one batch. Rows an admin created for the learner
 * (perks, transfers, special access, complimentary grants) are not checkouts:
 * they are counted separately as "granted" and kept out of the funnel.
 */

export const TIMEZONE = 'Asia/Dhaka';
const TZ_OFFSET = '+06:00';
const MAX_RANGE_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const funnelQuerySchema = z.object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    courseId: objectId.optional(),
    batchId: objectId.optional(),
});
export type FunnelQuery = z.infer<typeof funnelQuerySchema>;

/** Today's date in Dhaka as YYYY-MM-DD. */
const dhakaDate = (d: Date) => new Date(d.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);

export function resolveRange(q: FunnelQuery, now = new Date()) {
    const to = q.to ?? dhakaDate(now);
    const from = q.from ?? dhakaDate(new Date(new Date(`${to}T00:00:00${TZ_OFFSET}`).getTime() - 29 * DAY_MS));
    const start = new Date(`${from}T00:00:00${TZ_OFFSET}`);
    const end = new Date(new Date(`${to}T00:00:00${TZ_OFFSET}`).getTime() + DAY_MS); // exclusive
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid date');
    }
    if (start >= end) throw new ApiError(StatusCodes.BAD_REQUEST, '"from" must be on or before "to"');
    if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * DAY_MS) {
        throw new ApiError(StatusCodes.BAD_REQUEST, `Pick a range of ${MAX_RANGE_DAYS} days or less`);
    }
    return { from, to, start, end };
}

export const FUNNEL_STAGES = [
    { key: 'checkout', label: 'Checkout started' },
    { key: 'paymentSent', label: 'Payment sent' },
    { key: 'enrolled', label: 'Enrolled' },
    { key: 'startedLearning', label: 'Started learning' },
    { key: 'finishedLesson', label: 'Finished a lesson' },
    { key: 'completed', label: 'Completed course' },
    { key: 'certified', label: 'Certificate issued' },
] as const;
type StageKey = (typeof FUNNEL_STAGES)[number]['key'];

/** Payment statuses that mean the learner actually paid or submitted proof. */
const SENT_PAYMENT_STATUSES = [Status.Review, Status.Success, Status.Risk, Status.Refunded];

async function resolveBatchFilter(q: FunnelQuery): Promise<Types.ObjectId[] | null> {
    if (q.batchId) {
        const batch = await BatchModel.findById(q.batchId).select('courseId').lean();
        if (!batch) throw new ApiError(StatusCodes.NOT_FOUND, 'Batch not found');
        if (q.courseId && String(batch.courseId) !== q.courseId) {
            throw new ApiError(StatusCodes.BAD_REQUEST, 'That batch belongs to another course');
        }
        return [batch._id as Types.ObjectId];
    }
    if (q.courseId) {
        const batches = await BatchModel.find({ courseId: q.courseId }).select('_id').lean();
        return batches.map((b) => b._id as Types.ObjectId);
    }
    return null;
}

/** One flattened row per enrollment, with every stage resolved to 0/1. */
function enrollmentRowsPipeline(match: Record<string, unknown>) {
    return [
        { $match: match },
        {
            $lookup: {
                from: 'payments',
                localField: '_id',
                foreignField: 'enrollmentRef',
                pipeline: [{ $project: { status: 1, method: 1 } }],
                as: 'payments',
            },
        },
        {
            $lookup: {
                from: 'lessonprogresses',
                localField: '_id',
                foreignField: 'enrollmentId',
                pipeline: [
                    {
                        $group: {
                            _id: null,
                            started: {
                                $max: {
                                    $cond: [
                                        {
                                            $or: [
                                                { $ne: ['$status', LessonProgressStatus.NotStarted] },
                                                { $gt: ['$watchTime', 0] },
                                            ],
                                        },
                                        1,
                                        0,
                                    ],
                                },
                            },
                            finished: { $max: { $cond: [{ $eq: ['$status', LessonProgressStatus.Completed] }, 1, 0] } },
                        },
                    },
                ],
                as: 'progress',
            },
        },
        {
            $lookup: {
                from: 'batches',
                localField: 'batchId',
                foreignField: '_id',
                pipeline: [{ $project: { courseId: 1 } }],
                as: 'batch',
            },
        },
        {
            $project: {
                createdAt: 1,
                enrolledAt: 1,
                status: 1,
                courseId: { $first: '$batch.courseId' },
                paymentStatuses: '$payments.status',
                paidMethod: {
                    $first: {
                        $map: {
                            input: { $filter: { input: '$payments', cond: { $eq: ['$$this.status', Status.Success] } } },
                            in: '$$this.method',
                        },
                    },
                },
                granted: {
                    $or: [
                        { $eq: ['$grantedViaPerk', true] },
                        { $ne: [{ $ifNull: ['$transferredFromBatchId', null] }, null] },
                        { $eq: ['$accessType', 'special'] },
                        { $in: ['complimentary', '$payments.method'] },
                    ],
                },
                enrolled: { $cond: [{ $ne: [{ $ifNull: ['$enrolledAt', null] }, null] }, 1, 0] },
                started: { $ifNull: [{ $first: '$progress.started' }, 0] },
                finished: { $ifNull: [{ $first: '$progress.finished' }, 0] },
                completed: {
                    $cond: [
                        {
                            $or: [
                                { $eq: ['$status', EnrollmentStatus.Completed] },
                                { $ne: [{ $ifNull: ['$completedAt', null] }, null] },
                            ],
                        },
                        1,
                        0,
                    ],
                },
                certified: { $cond: [{ $eq: ['$certificateIssued', true] }, 1, 0] },
            },
        },
        {
            $addFields: {
                paymentSent: {
                    $cond: [
                        {
                            $or: [
                                { $eq: ['$enrolled', 1] },
                                { $gt: [{ $size: { $setIntersection: ['$paymentStatuses', SENT_PAYMENT_STATUSES] } }, 0] },
                            ],
                        },
                        1,
                        0,
                    ],
                },
                inReview: { $in: [Status.Review, '$paymentStatuses'] },
            },
        },
    ];
}

const sumOf = (field: string) => ({ $sum: `$${field}` });

export interface FunnelResult {
    range: { from: string; to: string; timezone: string };
    filters: { courseId: string | null; batchId: string | null };
    stages: { key: StageKey; label: string; count: number }[];
    notEnrolled: { inReview: number; awaitingPayment: number; failed: number; expired: number; other: number };
    paidMethods: { method: string; count: number }[];
    granted: number;
    medianHoursToEnroll: number | null;
    daily: { date: string; checkouts: number; enrolled: number }[];
    courses: { courseId: string; title: string; checkouts: number; enrolled: number; started: number; completed: number }[];
}

async function getFunnel(query: FunnelQuery): Promise<FunnelResult> {
    const { from, to, start, end } = resolveRange(query);
    const batchIds = await resolveBatchFilter(query);

    const match: Record<string, unknown> = { createdAt: { $gte: start, $lt: end } };
    if (batchIds) match.batchId = { $in: batchIds };

    const [facet] = await EnrollmentModel.aggregate([
        ...enrollmentRowsPipeline(match),
        {
            $facet: {
                granted: [{ $match: { granted: true } }, { $count: 'n' }],
                totals: [
                    { $match: { granted: false } },
                    {
                        $group: {
                            _id: null,
                            checkout: { $sum: 1 },
                            paymentSent: sumOf('paymentSent'),
                            enrolled: sumOf('enrolled'),
                            startedLearning: { $sum: { $cond: [{ $and: ['$enrolled', '$started'] }, 1, 0] } },
                            finishedLesson: { $sum: { $cond: [{ $and: ['$enrolled', '$finished'] }, 1, 0] } },
                            completed: { $sum: { $cond: [{ $and: ['$enrolled', '$completed'] }, 1, 0] } },
                            certified: { $sum: { $cond: [{ $and: ['$enrolled', '$certified'] }, 1, 0] } },
                        },
                    },
                ],
                notEnrolled: [
                    { $match: { granted: false, enrolled: 0 } },
                    {
                        $group: {
                            _id: {
                                $switch: {
                                    branches: [
                                        { case: '$inReview', then: 'inReview' },
                                        { case: { $eq: ['$status', EnrollmentStatus.PaymentFailed] }, then: 'failed' },
                                        { case: { $eq: ['$status', EnrollmentStatus.Expired] }, then: 'expired' },
                                        {
                                            case: { $in: ['$status', [EnrollmentStatus.PaymentPending, EnrollmentStatus.Pending]] },
                                            then: 'awaitingPayment',
                                        },
                                    ],
                                    default: 'other',
                                },
                            },
                            n: { $sum: 1 },
                        },
                    },
                ],
                paidMethods: [
                    { $match: { granted: false, enrolled: 1, paidMethod: { $ne: null } } },
                    { $group: { _id: '$paidMethod', n: { $sum: 1 } } },
                    { $sort: { n: -1 } },
                ],
                hoursToEnroll: [
                    { $match: { granted: false, enrolled: 1 } },
                    { $project: { h: { $divide: [{ $subtract: ['$enrolledAt', '$createdAt'] }, 3600000] } } },
                    { $match: { h: { $gte: 0 } } },
                    { $sort: { h: 1 } },
                    { $group: { _id: null, values: { $push: '$h' } } },
                ],
                daily: [
                    { $match: { granted: false } },
                    {
                        $group: {
                            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TIMEZONE } },
                            checkouts: { $sum: 1 },
                            enrolled: sumOf('enrolled'),
                        },
                    },
                ],
                courses: [
                    { $match: { granted: false } },
                    {
                        $group: {
                            _id: '$courseId',
                            checkouts: { $sum: 1 },
                            enrolled: sumOf('enrolled'),
                            started: { $sum: { $cond: [{ $and: ['$enrolled', '$started'] }, 1, 0] } },
                            completed: { $sum: { $cond: [{ $and: ['$enrolled', '$completed'] }, 1, 0] } },
                        },
                    },
                    { $sort: { checkouts: -1 } },
                ],
            },
        },
    ]);

    const totals = (facet.totals[0] ?? {}) as Partial<Record<StageKey, number>>;
    const stages = FUNNEL_STAGES.map((s) => ({ ...s, count: totals[s.key] ?? 0 }));

    const notEnrolled = { inReview: 0, awaitingPayment: 0, failed: 0, expired: 0, other: 0 };
    for (const r of facet.notEnrolled as { _id: keyof typeof notEnrolled; n: number }[]) notEnrolled[r._id] = r.n;

    const hours: number[] = facet.hoursToEnroll[0]?.values ?? [];
    const median = hours.length
        ? hours.length % 2
            ? hours[(hours.length - 1) / 2]
            : (hours[hours.length / 2 - 1] + hours[hours.length / 2]) / 2
        : null;

    // Fill every day in the range so the chart has no gaps.
    const byDay = new Map<string, { checkouts: number; enrolled: number }>(
        (facet.daily as { _id: string; checkouts: number; enrolled: number }[]).map((d) => [d._id, d])
    );
    const daily: FunnelResult['daily'] = [];
    for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) {
        const date = dhakaDate(new Date(t));
        const d = byDay.get(date);
        daily.push({ date, checkouts: d?.checkouts ?? 0, enrolled: d?.enrolled ?? 0 });
    }

    const courseRows = facet.courses as { _id: Types.ObjectId | null; checkouts: number; enrolled: number; started: number; completed: number }[];
    const titles = new Map(
        (await CourseModel.find({ _id: { $in: courseRows.map((c) => c._id).filter(Boolean) } }).select('title').lean()).map((c) => [
            String(c._id),
            c.title as string,
        ])
    );

    return {
        range: { from, to, timezone: TIMEZONE },
        filters: { courseId: query.courseId ?? null, batchId: query.batchId ?? null },
        stages,
        notEnrolled,
        paidMethods: (facet.paidMethods as { _id: string; n: number }[]).map((m) => ({ method: m._id, count: m.n })),
        granted: facet.granted[0]?.n ?? 0,
        medianHoursToEnroll: median === null ? null : Math.round(median * 10) / 10,
        daily,
        courses: courseRows.map((c) => ({
            courseId: c._id ? String(c._id) : 'unknown',
            title: (c._id && titles.get(String(c._id))) || 'Deleted course',
            checkouts: c.checkouts,
            enrolled: c.enrolled,
            started: c.started,
            completed: c.completed,
        })),
    };
}

/** Courses with their batches, for the page's filters. */
async function getFilterOptions() {
    const [courses, batches] = await Promise.all([
        CourseModel.find().select('title').sort({ createdAt: -1 }).lean(),
        BatchModel.find().select('courseId title batchNumber').sort({ batchNumber: -1 }).lean(),
    ]);
    return courses.map((c) => ({
        _id: String(c._id),
        title: c.title as string,
        batches: batches
            .filter((b) => String(b.courseId) === String(c._id))
            .map((b) => ({ _id: String(b._id), title: b.title as string, batchNumber: b.batchNumber as number })),
    }));
}

export const FunnelService = { getFunnel, getFilterOptions };
