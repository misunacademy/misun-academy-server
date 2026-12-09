import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../utils/catchAsync.js';
import sendResponse from '../../utils/sendResponse.js';
import { SystemHealthService } from './systemHealth.service.js';

const getSystemHealth = catchAsync(async (_req: Request, res: Response) => {
    const data = await SystemHealthService.getSystemHealth();
    // Always 200: the payload carries status, so the page can render a "down"
    // database state instead of a generic request error.
    res.setHeader('Cache-Control', 'no-store');
    sendResponse(res, {
        statusCode: StatusCodes.OK,
        success: true,
        message: 'System health retrieved successfully',
        data,
    });
});

export const SystemHealthController = { getSystemHealth };
