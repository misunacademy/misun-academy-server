import express from 'express';
import { AdminAuthRoutes } from '../modules/Admin/admin.routes.js';
import { BatchRoutes } from '../modules/Batch/batch.routes.js';
import { PaymentRoutes } from '../modules/Payment/payment.routes.js';
import { DashboardRoutes } from '../modules/Dashboard/dashboard.routes.js';
import { CourseRoutes } from '../modules/Course/course.routes.js';
import { ContentRoutes } from '../modules/Content/content.routes.js';
// BetterAuthRoutes moved to app.ts (must be before express.json())
import { EnrollmentRoutes } from '../modules/Enrollment/enrollment.routes.js';
import { CourseEnrollmentRoutes } from '../modules/Enrollment/courseEnrollment.routes.js';
import { InstructorRoutes } from '../modules/Instructor/instructor.routes.js';
import { CertificateRoutes } from '../modules/Certificate/certificate.routes.js';
import { UploadRoutes } from '../modules/Upload/upload.routes.js';
import { UserRoutes } from '../modules/User/user.routes.js';
import { ModuleRoutes } from '../modules/Module/module.routes.js';
import { LessonRoutes } from '../modules/Lesson/lesson.routes.js';
import { RecordingRoutes } from '../modules/Recording/recording.routes.js';
import { ProfileRoutes } from '../modules/Profile/profile.routes.js';
import { SettingsRoutes } from '../modules/Settings/settings.routes.js';
import { EmployeeRoutes } from '../modules/Employee/employee.routes.js';
import { ChatRoutes } from '../modules/Chat/chat.routes.js';
import { NotificationRoutes } from '../modules/Notification/notification.routes.js';
import { QuizRoutes } from '../modules/Quiz/quiz.routes.js';
import { QuestionRoutes } from '../modules/Quiz/question.routes.js';
import { AttemptRoutes } from '../modules/Quiz/attempt.routes.js';
import { LeaderboardRoutes } from '../modules/Quiz/leaderboard.routes.js';
import { AuditLogRoutes } from '../modules/AuditLog/auditLog.routes.js';
import { SystemHealthRoutes } from '../modules/SystemHealth/systemHealth.routes.js';
import { SiteContentRoutes } from '../modules/SiteContent/siteContent.routes.js';
import { AnalyticsRoutes } from '../modules/Analytics/analytics.routes.js';
import { BulkReviewRoutes } from '../modules/BulkReview/bulkReview.routes.js';
import { BootcampRoutes } from '../modules/Bootcamp/bootcamp.routes.js';
import { AnnouncementRoutes } from '../modules/Announcement/announcement.routes.js';
import { RefundRoutes } from '../modules/Refund/refund.routes.js';
import { PrivacyRoutes } from '../modules/Privacy/privacy.routes.js';
import { EnrollmentPerkRoutes } from '../modules/EnrollmentPerk/enrollmentPerk.routes.js';
import { DigitalProductRoutes } from '../modules/DigitalProduct/digitalProduct.routes.js';


const router = express.Router();

const moduleRoutes = [
    // Better Auth route is now mounted directly in app.ts before express.json()
    {
        path: '/admin',
        route: AdminAuthRoutes,
    },
    {
        path: '/courses',
        route: CourseRoutes,
    },
    {
        path: '/batches',
        route: BatchRoutes,
    },
    {
        path: '/content',
        route: ContentRoutes,
    },
    {
        path: '/admin/modules',
        route: ModuleRoutes,
    },
    {
        path: '/admin/lessons',
        route: LessonRoutes,
    },
    {
        path: '/recordings',
        route: RecordingRoutes,
    },
    {
        path: '/enrollments',
        route: EnrollmentRoutes,
    },
    {
        path: '/course-enrollment',
        route: CourseEnrollmentRoutes,
    },
    {
        path: '/instructor',
        route: InstructorRoutes,
    },
    {
        path: '/certificates',
        route: CertificateRoutes,
    },
    {
        path: '/payments',
        route: PaymentRoutes,
    },
    {
        path: '/refunds',
        route: RefundRoutes,
    },
    {
        path: '/dashboard',
        route: DashboardRoutes,
    },
    {
        path: '/upload',
        route: UploadRoutes,
    },
    {
        path: '/profile',
        route: ProfileRoutes,
    },
    {
        path: '/settings',
        route: SettingsRoutes,
    },
    {
        path: '/',
        route: UserRoutes,
    },
    {
        path: '/employee',
        route: EmployeeRoutes,
    },
    {
        path: '/chat',
        route: ChatRoutes,
    },
    {
        path: '/notifications',
        route: NotificationRoutes,
    },
    {
        path: '/admin/quizzes',
        route: QuizRoutes,
    },
    {
        path: '/admin/quizzes',
        route: QuestionRoutes,
    },
    {
        path: '/quizzes',
        route: AttemptRoutes,
    },
    {
        path: '/gamification',
        route: LeaderboardRoutes,
    },
    {
        path: '/audit-logs',
        route: AuditLogRoutes,
    },
    {
        path: '/system-health',
        route: SystemHealthRoutes,
    },
    {
        path: '/site-content',
        route: SiteContentRoutes,
    },
    {
        path: '/analytics',
        route: AnalyticsRoutes,
    },
    {
        path: '/bulk-review',
        route: BulkReviewRoutes,
    },
    {
        path: '/bootcamp',
        route: BootcampRoutes,
    },
    {
        path: '/announcements',
        route: AnnouncementRoutes,
    },
    {
        path: '/privacy',
        route: PrivacyRoutes,
    },
    {
        path: '/enrollment-perks',
        route: EnrollmentPerkRoutes,
    },
    {
        path: '/digital-products',
        route: DigitalProductRoutes,
    },
];

moduleRoutes.forEach(route => router.use(route.path, route.route));
export default router;