import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../utils/catchAsync.js';
import sendResponse from '../../utils/sendResponse.js';
import { FunnelService, funnelQuerySchema } from './funnel.service.js';

const getFunnel = catchAsync(async (req: Request, res: Response) => {
    // Parsed here: validateRequest doesn't write query values back in Express 5.
    const query = funnelQuerySchema.parse(req.query);
    const data = await FunnelService.getFunnel(query);
    res.setHeader('Cache-Control', 'no-store');
    sendResponse(res, { statusCode: StatusCodes.OK, success: true, message: 'Funnel retrieved successfully', data });
});

const getFilterOptions = catchAsync(async (_req: Request, res: Response) => {
    const data = await FunnelService.getFilterOptions();
    sendResponse(res, { statusCode: StatusCodes.OK, success: true, message: 'Filter options retrieved successfully', data });
});

export const AnalyticsController = { getFunnel, getFilterOptions };
