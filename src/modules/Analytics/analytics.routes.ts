import express from 'express';
import { AnalyticsController } from './analytics.controller.js';
import { requireAuth, requireAdmin } from '../../middlewares/betterAuth.js';

const router = express.Router();

// Sales and learner analytics: admins and superadmins only.
router.use(requireAuth, requireAdmin);

router.get('/funnel', AnalyticsController.getFunnel);
router.get('/funnel/options', AnalyticsController.getFilterOptions);

export const AnalyticsRoutes = router;
