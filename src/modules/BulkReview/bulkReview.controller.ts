import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../utils/catchAsync.js';
import sendResponse from '../../utils/sendResponse.js';
import { BulkReviewService, bulkReviewSchema } from './bulkReview.service.js';

const run = catchAsync(async (req: Request, res: Response) => {
    // validateRequest already checked the request; parse again to get the de-duplicated ids and typed params.
    const { params, body } = bulkReviewSchema.parse({ params: req.params, body: req.body });
    const adminId = (req.user as { id: string }).id;
    const data = await BulkReviewService.run(params.queue, body, adminId);
    const done = data.succeeded.length;
    sendResponse(res, {
        statusCode: StatusCodes.OK,
        success: true,
        message: `${done} ${body.decision === 'approve' ? 'approved' : 'rejected'}, ${data.skipped.length} skipped, ${data.failed.length} failed`,
        data,
    });
});

export const BulkReviewController = { run };
