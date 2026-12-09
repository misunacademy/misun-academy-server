import { StatusCodes } from 'http-status-codes';
import ApiError from '../../errors/ApiError.js';
import { normalizeVideoId, buildDrivePreviewUrl } from '../../utils/video.utils.js';
import { RecordingModel } from './recording.model.js';
import { IRecording } from './recording.interface.js';
import { EnrollmentModel } from '../Enrollment/enrollment.model.js';
import { CourseModel } from '../Course/course.model.js';
import { BatchModel } from '../Batch/batch.model.js';
import { Role } from '../../types/role.js';
import { EnrollmentStatus } from '../../types/common.js';
import { NotificationService } from '../Notification/notification.service.js';
import { logger } from '../../config/logger.js';

const sendPublishNotification = (recording: IRecording, userId: string): void => {
    setImmediate(async () => {
        try {
            await NotificationService.createBatchNotification(
                recording.batchId.toString(),
                {
                    type: 'recording_published',
                    title: 'New Live Recording',
                    message: `New recording "${recording.title}" is now available`,
                    link: '/my-classes',
                },
                userId
            );
        } catch (error) {
            logger.error(error, 'Failed to send recording notification');
        }
    });
};

const getInstructorCourseIds = async (userId: string): Promise<string[]> => {
    const assignedCourses = await CourseModel.find(
        { instructorId: userId },
        '_id'
    ).lean();
    return assignedCourses.map((c: any) => c._id.toString());
};

type RecordingActor = { id: string; role: string };

// Instructors may only manage recordings of courses assigned to them; admins
// manage all. Without this, any instructor could edit or delete another
// course's recordings and push "new recording" notifications to its batches.
const assertCanManageCourse = async (actor: RecordingActor | undefined, courseId: unknown) => {
    if (!actor || actor.role !== Role.INSTRUCTOR) return;
    const assigned = await getInstructorCourseIds(actor.id);
    if (!courseId || !assigned.includes(String(courseId))) {
        throw new ApiError(StatusCodes.FORBIDDEN, 'You are not assigned to this course');
    }
};

// A recording's batch must belong to its course, otherwise a recording filed
// under your own course could notify (and be shown to) another course's batch.
const assertBatchInCourse = async (batchId: unknown, courseId: unknown) => {
    if (!batchId) return;
    const batch = await BatchModel.findById(batchId).select('courseId').lean();
    if (!batch || String((batch as any).courseId) !== String(courseId)) {
        throw new ApiError(StatusCodes.BAD_REQUEST, 'Batch does not belong to this course');
    }
};

const createRecording = async (
    recordingData: Partial<IRecording>,
    createdBy: string,
    actor?: RecordingActor
): Promise<IRecording> => {
    await assertCanManageCourse(actor, recordingData.courseId);
    await assertBatchInCourse(recordingData.batchId, recordingData.courseId);

    if (recordingData.videoSource && recordingData.videoId) {
        recordingData.videoId = normalizeVideoId(recordingData.videoSource, recordingData.videoId);
        recordingData.videoUrl =
            recordingData.videoSource === 'youtube'
                ? `https://www.youtube.com/embed/${recordingData.videoId}`
                : buildDrivePreviewUrl(recordingData.videoId);
    }

    const recording = await RecordingModel.create({
        ...recordingData,
        createdBy,
    });

    if (recording.isPublished) {
        sendPublishNotification(recording, createdBy);
    }

    return recording;
};

const getAllRecordings = async (filters: {
    courseId?: string;
    courseIds?: string[];
    batchId?: string;
    isPublished?: boolean;
    page?: number;
    limit?: number;
    /** If true, restrict to courses assigned to the instructor */
    userId?: string;
    userRole?: string;
}) => {
    const { courseId, courseIds, batchId, isPublished, page = 1, limit = 20, userId, userRole } = filters;

    const query: any = {};

    if (userRole === Role.INSTRUCTOR && userId) {
        const assignedIds = await getInstructorCourseIds(userId);

        if (assignedIds.length === 0 || (courseId && !assignedIds.includes(courseId))) {
            return {
                data: [],
                meta: { page, limit, total: 0, totalPages: 0 },
            };
        }

        query.courseId = courseId ? courseId : { $in: assignedIds };
    } else if (courseId) {
        query.courseId = courseId;
    } else if (courseIds && courseIds.length > 0) {
        query.courseId = { $in: courseIds };
    }

    if (batchId) query.batchId = batchId;
    if (isPublished !== undefined) query.isPublished = isPublished;

    const skip = (page - 1) * limit;

    const [recordings, total] = await Promise.all([
        RecordingModel.find(query)
            .populate('courseId', 'title slug')
            .populate('batchId', 'title batchNumber')
            .populate('instructor', 'name email')
            .sort({ sessionDate: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        RecordingModel.countDocuments(query),
    ]);

    return {
        data: recordings,
        meta: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit),
        },
    };
};

const getRecordingById = async (recordingId: string, actor?: RecordingActor): Promise<IRecording> => {
    const recording = await RecordingModel.findById(recordingId)
        .populate('courseId', 'title slug')
        .populate('batchId', 'title batchNumber')
        .populate('instructor', 'name email')
        .lean();

    if (!recording) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
    }

    const courseRef = recording.courseId as unknown as { _id?: unknown } | undefined;
    await assertCanManageCourse(actor, courseRef?._id ?? recording.courseId);

    return recording;
};

const getBatchRecordings = async (batchId: string) => {
    const recordings = await RecordingModel.find({
        batchId,
        isPublished: true,
    })
        .populate('instructor', 'name email')
        .sort({ sessionDate: -1 })
        .lean();

    return recordings;
};

const getStudentRecordings = async (userId: string) => {
    // Get student's enrollments
    const enrollments = await EnrollmentModel.find({
        userId: userId,
        status: 'active',
    }).select('batchId').lean();

    const batchIds = enrollments.map((e: any) => e.batchId);

    // Get all published recordings for enrolled batches
    const recordings = await RecordingModel.find({
        batchId: { $in: batchIds },
        isPublished: true,
    })
        .populate('courseId', 'title slug')
        .populate('batchId', 'title batchNumber')
        .populate('instructor', 'name email')
        .sort({ sessionDate: -1 })
        .lean();

    return recordings;
};

const updateRecording = async (
    recordingId: string,
    updateData: Partial<IRecording>,
    userId?: string,
    actor?: RecordingActor
): Promise<IRecording> => {
    const oldRecording = await RecordingModel.findById(recordingId).lean();

    if (!oldRecording) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
    }

    await assertCanManageCourse(actor, oldRecording.courseId);
    const nextCourseId = updateData.courseId ?? oldRecording.courseId;
    if (updateData.courseId !== undefined) await assertCanManageCourse(actor, nextCourseId);
    if (updateData.courseId !== undefined || updateData.batchId !== undefined) {
        await assertBatchInCourse(updateData.batchId ?? oldRecording.batchId, nextCourseId);
    }

    if (updateData.videoSource && updateData.videoId) {
        updateData.videoId = normalizeVideoId(updateData.videoSource, updateData.videoId as string);
        updateData.videoUrl =
            updateData.videoSource === 'youtube'
                ? `https://www.youtube.com/embed/${updateData.videoId}`
                : buildDrivePreviewUrl(updateData.videoId as string);
    }

    const recording = await RecordingModel.findByIdAndUpdate(
        recordingId,
        { $set: updateData },
        { new: true, runValidators: true }
    );

    if (!recording) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
    }

    if (!oldRecording.isPublished && recording.isPublished && userId) {
        sendPublishNotification(recording, userId);
    }

    return recording;
};

const deleteRecording = async (recordingId: string, actor?: RecordingActor): Promise<void> => {
    const existing = await RecordingModel.findById(recordingId).select('courseId').lean();
    if (!existing) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
    }
    await assertCanManageCourse(actor, existing.courseId);

    await RecordingModel.findByIdAndDelete(recordingId);
};

const incrementViewCount = async (recordingId: string, userId?: string, userRole?: string): Promise<void> => {
    const recording = await RecordingModel.findById(recordingId).lean();
    if (!recording) {
        throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
    }
    // Staff preview their own content — only learners need batch enrollment.
    const isStaff = userRole === Role.ADMIN || userRole === Role.SUPERADMIN || userRole === Role.INSTRUCTOR;
    // Only learners enrolled in the recording's batch count toward views.
    // Mask as 404 (not 403) so recording IDs can't be probed for existence.
    if (userId && recording.batchId && !isStaff) {
        const enrollment = await EnrollmentModel.findOne({
            userId,
            batchId: recording.batchId,
            status: EnrollmentStatus.Active,
        }).lean();
        if (!enrollment) {
            throw new ApiError(StatusCodes.NOT_FOUND, 'Recording not found');
        }
    }
    await RecordingModel.findByIdAndUpdate(recordingId, {
        $inc: { viewCount: 1 },
    });
};

export const RecordingService = {
    createRecording,
    getAllRecordings,
    getRecordingById,
    getBatchRecordings,
    getStudentRecordings,
    updateRecording,
    deleteRecording,
    incrementViewCount,
    getInstructorCourseIds,
};
