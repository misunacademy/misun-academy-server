import express from 'express';
import { LessonController } from './lesson.controller.js';
import { requireAuth, requireAdmin } from '../../middlewares/betterAuth.js';
import validateRequest from '../../middlewares/validateRequest.js';
import { createLessonSchema, updateLessonSchema, reorderLessonsSchema } from '../../validations/lesson.validation.js';

const router = express.Router();

// All routes require learner authentication
router.use(requireAuth);

// Admin-only routes
router.post('/modules/:moduleId/lessons', requireAdmin, validateRequest(createLessonSchema), LessonController.createLesson);
router.put('/modules/:moduleId/lessons/reorder', requireAdmin, validateRequest(reorderLessonsSchema), LessonController.reorderLessons);
router.put('/lessons/:lessonId', requireAdmin, validateRequest(updateLessonSchema), LessonController.updateLesson);
router.delete('/lessons/:lessonId', requireAdmin, LessonController.deleteLesson);

// Full lesson documents (videoUrl / videoId / content) for the admin course
// editor only. These used to be open to any signed-in user, and module IDs
// are public via GET /courses/:id, so any free account could read every paid
// lesson. Learners get lesson content through /content/* (enrollment-gated)
// and /courses/:id/classroom; instructors through /instructor/* (scoped).
router.get('/modules/:moduleId/lessons', requireAdmin, LessonController.getModuleLessons);
router.get('/lessons/:lessonId', requireAdmin, LessonController.getLessonById);

// Generate signed video URL — learner-authenticated (enrollment-checked in service)
router.get('/lessons/:lessonId/signed-url', LessonController.generateSignedVideoUrl);

export const LessonRoutes = router;
