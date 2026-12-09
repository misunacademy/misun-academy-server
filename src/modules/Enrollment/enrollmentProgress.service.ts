import { ModuleProgressModel } from '../Progress/moduleProgress.model.js';
import { ModuleModel } from '../Module/module.model.js';
import { BatchModel } from '../Batch/batch.model.js';
import { EnrollmentModel } from './enrollment.model.js';
import { PaymentModel } from '../Payment/payment.model.js';
import { ProgressStatus, EnrollmentStatus } from '../../types/common.js';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../errors/ApiError.js';
import { CourseModel } from '../Course/course.model.js';

export const initializeModuleProgress = async (enrollmentId: string) => {
    const enrollment = await EnrollmentModel.findById(enrollmentId).lean();
    if (!enrollment) return null;

    const batchPopulated = await BatchModel.findById(enrollment.batchId).populate('courseId').lean();
    if (!batchPopulated) return null;

    const courseId = (batchPopulated as any).courseId?._id;
    if (!courseId) return null;

    const existing = await ModuleProgressModel.find({ enrollmentId }).lean();
    const byModuleId = new Map(existing.map((row: any) => [row.moduleId.toString(), row]));

    const modules = await ModuleModel.find({ courseId, batchId: enrollment.batchId }).sort({ orderIndex: 1 }).lean();
    if (modules.length === 0) return null;

    const isRecorded = (batchPopulated as any).deliveryMode === 'recorded' || (batchPopulated as any).isEvergreen === true;

    // Backfill modules added after a partial initialization instead of
    // bailing out on the first existing row. Gating mirrors fresh init:
    // every predecessor must be Completed (or, for recorded batches, unlock all).
    let allPreviousCompleted = true;
    const missing = [];
    for (const [index, module] of (modules as any[]).entries()) {
        const key = module._id.toString();
        if (!byModuleId.has(key)) {
            missing.push({
                enrollmentId,
                moduleId: module._id,
                status: isRecorded || allPreviousCompleted
                    ? ProgressStatus.Unlocked
                    : ProgressStatus.Locked,
                unlockedAt: isRecorded || allPreviousCompleted || index === 0 ? new Date() : undefined,
                completionPercentage: 0,
            });
        }
        const current = byModuleId.get(key);
        if (!current || current.status !== ProgressStatus.Completed) {
            allPreviousCompleted = false;
        }
    }

    if (missing.length > 0) {
        const inserted = await ModuleProgressModel.insertMany(missing);
        return existing.length > 0 ? existing[0] : inserted;
    }

    return (existing[0] as any) ?? null;
};

export const getUserEnrollments = async (userId: string, status?: EnrollmentStatus) => {
    if (status === EnrollmentStatus.PaymentFailed || status === EnrollmentStatus.Expired) {
        return [];
    }

    const query: any = { userId };
    if (status) {
        query.status = status;
    } else {
        query.status = {
            $nin: [EnrollmentStatus.PaymentFailed, EnrollmentStatus.Expired],
        };
    }

    const enrollments = await EnrollmentModel.find(query)
        .populate({
            path: 'batchId',
            populate: { path: 'courseId', select: 'title thumbnailImage category level isCertificateAvailable' },
        })
        .sort({ createdAt: -1 })
        .lean();

    const enrollmentIds = enrollments.map((e: any) => e._id);
    // Attach latest payment status + expiry so the frontend can decide whether
    // an unpaid enrollment is resumable (Pending + not expired) or should be
    // treated as a fresh checkout (Cancel/Failed/Expired payment).
    const latestPayments = await PaymentModel.aggregate([
        { $match: { enrollmentRef: { $in: enrollmentIds } } },
        { $sort: { createdAt: -1 } },
        {
            $group: {
                _id: '$enrollmentRef',
                status: { $first: '$status' },
                expiresAt: { $first: '$expiresAt' },
                transactionId: { $first: '$transactionId' },
            },
        },
    ]);
    const paymentByEnrollment = new Map(
        (latestPayments as any[]).map((p) => [p._id?.toString(), p])
    );

    const allModuleProgress = await ModuleProgressModel.find({ enrollmentId: { $in: enrollmentIds } }).lean();
    const progressByEnrollment: Record<string, any[]> = {};
    for (const mp of allModuleProgress as any[]) {
        const key = mp.enrollmentId?.toString();
        if (key) {
            if (!progressByEnrollment[key]) progressByEnrollment[key] = [];
            progressByEnrollment[key].push(mp);
        }
    }

    const batchCoursePairs: Record<string, { courseId: string; batchId: string }> = {};
    for (const enrollment of enrollments as any[]) {
        const resolvedBatchId = enrollment.batchId?._id ?? enrollment.batchId;
        const resolvedCourseId = enrollment.batchId?.courseId?._id ?? enrollment.batchId?.courseId;
        const key = `${resolvedCourseId}_${resolvedBatchId}`;
        if (resolvedCourseId && resolvedBatchId && !batchCoursePairs[key]) {
            batchCoursePairs[key] = { courseId: resolvedCourseId, batchId: resolvedBatchId };
        }
    }

    const pairValues = Object.values(batchCoursePairs);
    const allModules = pairValues.length > 0
        ? await ModuleModel.find({ $or: pairValues.map((p) => ({ courseId: p.courseId, batchId: p.batchId })) }).lean()
        : [];
    const modulesByPair: Record<string, any[]> = {};
    for (const mod of allModules as any[]) {
        const key = `${mod.courseId?.toString()}_${mod.batchId?.toString()}`;
        if (key) {
            if (!modulesByPair[key]) modulesByPair[key] = [];
            modulesByPair[key].push(mod);
        }
    }

    return (enrollments as any[]).map((enrollment) => {
        const key = enrollment._id?.toString();
        const moduleProgress = key ? progressByEnrollment[key] || [] : [];
        const resolvedBatchId = enrollment.batchId?._id ?? enrollment.batchId;
        const resolvedCourseId = enrollment.batchId?.courseId?._id ?? enrollment.batchId?.courseId;
        const pairKey = `${resolvedCourseId}_${resolvedBatchId}`;
        const modules = modulesByPair[pairKey] || [];

        const totalModules = modules.length;
        const completedModules = moduleProgress.filter((p: any) => p.status === ProgressStatus.Completed).length;
        const overallProgress = totalModules > 0 ? Math.round((moduleProgress.reduce((sum: number, m: any) => sum + (m.completionPercentage || 0), 0) / totalModules)) : 0;

        const latestPayment = paymentByEnrollment.get(key);

        return {
            ...enrollment,
            latestPaymentStatus: latestPayment?.status ?? null,
            latestPaymentExpiresAt: latestPayment?.expiresAt ?? null,
            latestPaymentTransactionId: latestPayment?.transactionId ?? null,
            isCertificateAvailable: enrollment.batchId?.courseId?.isCertificateAvailable !== undefined
                ? enrollment.batchId.courseId.isCertificateAvailable
                : true,
            progress: { totalModules, completedModules, overallProgress },
        };
    });
};


export const getEnrollmentDetails = async (
    enrollmentId: string,
    userId: string,
    isStaff = false,
    role?: string
) => {
    const enrollment = await EnrollmentModel.findOne({ _id: enrollmentId })
        .populate({
            path: 'batchId',
            populate: [
                { path: 'courseId', select: 'title slug thumbnailImage description' },
                { path: 'instructors', populate: 'userId' },
            ],
        })
        .populate('userId', 'name email phone')
        .lean();

    if (!enrollment) throw new ApiError(StatusCodes.NOT_FOUND, 'Enrollment not found');

    // Instructors are scoped to batches they teach; admins/superadmins see all
    if (isStaff) {
        if (role === 'instructor') {
            // Same rule as every /instructor/* route: an instructor sees
            // enrollments of courses assigned to them (Course.instructorId).
            // The old check compared populated Instructor docs via toString()
            // ("[object Object]"), so it never matched and always 404'd.
            const courseRef = (enrollment as any).batchId?.courseId;
            const courseId = courseRef?._id ?? courseRef;
            const teachesCourse = courseId
                ? await CourseModel.exists({ _id: courseId, instructorId: userId })
                : null;
            if (!teachesCourse) {
                throw new ApiError(StatusCodes.NOT_FOUND, 'Enrollment not found');
            }
        }
    } else {
        // Learners are scoped to their own rows. After .populate('userId'),
        // enrollment.userId is an object, so compare _id.
        const enrollmentUserId = (enrollment as any).userId?._id ?? (enrollment as any).userId;
        if (String(enrollmentUserId) !== userId) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Enrollment not found');
        }
    }

    const resolvedBatchId = (enrollment as any).batchId?._id ?? (enrollment as any).batchId;
    const resolvedCourseId = (enrollment as any).batchId?.courseId?._id ?? (enrollment as any).batchId?.courseId;
    const modules = await ModuleModel.find({ courseId: resolvedCourseId, batchId: resolvedBatchId }).sort({ orderIndex: 1 }).lean();
    const moduleProgress = await ModuleProgressModel.find({ enrollmentId }).lean();

    const moduleProgressMap = new Map((moduleProgress as any[]).map((mp) => [mp.moduleId?.toString(), mp]));
    const totalModules = modules.length;
    const completedModules = moduleProgress.filter((m: any) => m.status === ProgressStatus.Completed).length;
    const overallProgress = totalModules > 0 ? Math.round((moduleProgress.reduce((sum: number, m: any) => sum + m.completionPercentage, 0) / totalModules)) : 0;

    return {
        ...(enrollment as any),
        progress: { totalModules, completedModules, overallProgress },
        modules: modules.map((module: any) => ({
            ...module,
            progress: moduleProgressMap.get(module._id?.toString()) || null,
        })),
    };
};
