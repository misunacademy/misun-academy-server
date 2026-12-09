import express from 'express';
import { SiteContentController } from './siteContent.controller.js';
import { SiteContentValidation } from './siteContent.validation.js';
import { requireAuth, requireAdmin } from '../../middlewares/betterAuth.js';
import validateRequest from '../../middlewares/validateRequest.js';

const router = express.Router();

router.get('/:key', validateRequest(SiteContentValidation.getContent), SiteContentController.getContent);

router.patch(
    '/:key',
    requireAuth,
    requireAdmin,
    validateRequest(SiteContentValidation.updateSection),
    SiteContentController.updateSection
);

export const SiteContentRoutes = router;
