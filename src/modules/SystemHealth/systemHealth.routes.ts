import express from 'express';
import { SystemHealthController } from './systemHealth.controller.js';
import { requireAuth, requireSuperAdmin } from '../../middlewares/betterAuth.js';

const router = express.Router();

// Runtime internals (memory, job errors, failed email recipients) are for
// superadmins only — the public /health endpoint stays minimal.
router.use(requireAuth, requireSuperAdmin);

router.get('/', SystemHealthController.getSystemHealth);

export const SystemHealthRoutes = router;
