import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../utils/catchAsync.js';
import sendResponse from '../../utils/sendResponse.js';
import { recordAudit } from '../../models/auditLog.model.js';
import { SiteContentService } from './siteContent.service.js';
import type { SiteContentKey } from './siteContent.constants.js';

const getContent = catchAsync(async (req: Request, res: Response) => {
    const result = await SiteContentService.getContent(req.params.key as SiteContentKey);
    // Public and read on every home render; a short shared cache is fine.
    res.setHeader('Cache-Control', 'public, max-age=30');
    sendResponse(res, { statusCode: StatusCodes.OK, success: true, message: 'Content retrieved', data: result });
});

const updateSection = catchAsync(async (req: Request, res: Response) => {
    const key = req.params.key as SiteContentKey;
    const { section, data } = req.body as { section: string; data: unknown };
    const actorId = (req.user as { id?: string } | undefined)?.id;
    const result = await SiteContentService.updateSection(key, section, data, actorId);

    await recordAudit({
        actor: actorId,
        action: data === null ? 'site_content.reset' : 'site_content.update',
        targetType: 'SiteContent',
        targetId: `${key}.${section}`,
        metadata: { key, section },
    });

    sendResponse(res, {
        statusCode: StatusCodes.OK,
        success: true,
        message: data === null ? 'Section reset to default' : 'Section saved',
        data: result,
    });
});

export const SiteContentController = { getContent, updateSection };
