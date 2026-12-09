import express from 'express';
import { BulkReviewController } from './bulkReview.controller.js';
import { bulkReviewSchema } from './bulkReview.service.js';
import validateRequest from '../../middlewares/validateRequest.js';
import { requireAuth, requireAdmin } from '../../middlewares/betterAuth.js';

const router = express.Router();

router.post('/:queue', requireAuth, requireAdmin, validateRequest(bulkReviewSchema), BulkReviewController.run);

export const BulkReviewRoutes = router;
