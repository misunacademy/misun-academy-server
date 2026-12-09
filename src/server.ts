import http, { Server } from 'http';
import app from './app.js';
import env from './config/env.js';
import { logger } from './config/logger.js';
import { connectDB, disconnectDB } from './config/database.js';
import { initializeEmailWorker, stopEmailWorker } from './services/emailService.js';
import { stopAllSchedulers } from './utils/jobLock.js';
import { scheduleEmployeeBirthdayReminders } from './utils/employeeBirthdayReminderScheduler.js';
import { scheduleBatchTransitions } from './utils/batchScheduler.js';
import { scheduleBatchReminders } from './utils/batchReminderScheduler.js';
import { schedulePaymentMaintenance } from './utils/paymentMaintenanceScheduler.js';
import { scheduleChatConversationPurge } from './utils/chatConversationPurgeScheduler.js';
import { initializeSocketIO, closeSocketIO } from './services/socketService.js';

let server: Server | null = null;
let dbConnected = false;

async function initializeDatabase() {
    if (!dbConnected) {
        try {
            await connectDB();
            logger.info('Database connected');
            dbConnected = true;

            initializeEmailWorker();
            scheduleEmployeeBirthdayReminders();
            scheduleBatchTransitions();
            scheduleBatchReminders();
            schedulePaymentMaintenance();
            scheduleChatConversationPurge();
        } catch (error) {
            logger.error(error, 'Error connecting to database');
            throw error;
        }
    }
}

async function startServer() {
    try {
        if (env.NODE_ENV === 'production' && !env.CRON_SECRET) {
            logger.warn(
                'CRON_SECRET is not set — Vercel cron calls to batch auto-transition will 401. Set CRON_SECRET in production.'
            );
        }
        await initializeDatabase();

        server = http.createServer(app);

        initializeSocketIO(server);

        server.listen(env.PORT, () => {
            logger.info(`Server is running on port ${env.PORT}`);
        });

        handleProcessEvents();
    } catch (error) {
        logger.error(error, 'Error during server startup');
        process.exit(1);
    }
}

let shuttingDown = false;

async function gracefulShutdown(signal: string) {
    // A second signal (or an error during shutdown) must not restart the
    // sequence and race the first one.
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn(`Received ${signal}, shutting down gracefully...`);

    // Stop background work first so no new job/email batch starts while the
    // HTTP server drains (in-flight jobs finish; their locks are leases).
    stopAllSchedulers();
    stopEmailWorker();

    const shutdownTimeout = setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
    }, 30000);

    if (server) {
        server.close(async () => {
            try {
                closeSocketIO();
                await disconnectDB();
                logger.info('Graceful shutdown complete');
            } catch (error) {
                logger.error(error, 'Error during shutdown');
            } finally {
                clearTimeout(shutdownTimeout);
                process.exit(0);
            }
        });

        // Force close connections after 10s
        setTimeout(() => {
            server?.closeAllConnections?.();
        }, 10000);
    } else {
        clearTimeout(shutdownTimeout);
        process.exit(0);
    }
}

function handleProcessEvents() {
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    process.on('uncaughtException', (error) => {
        logger.error(error, 'Uncaught Exception');
        gracefulShutdown('uncaughtException');
    });

    process.on('unhandledRejection', (reason) => {
        logger.error(reason as Error, 'Unhandled Rejection');
        gracefulShutdown('unhandledRejection');
    });
}

if (!process.env.VERCEL) {
    startServer();
}

export default app;
