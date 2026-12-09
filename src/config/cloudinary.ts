import { v2 as cloudinary } from 'cloudinary';
import env from './env.js';
import { logger } from './logger.js';

cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
});

export type CloudinaryStatus = {
    state: 'ok' | 'error' | 'not_configured' | 'unknown';
    checkedAt?: string;
    message?: string;
};

// Last known reachability, shown on the admin System Health page.
let lastStatus: CloudinaryStatus = { state: 'unknown' };
let inFlight: Promise<CloudinaryStatus> | null = null;
const RECHECK_AFTER_MS = 5 * 60 * 1000;

const describeError = (error: unknown): string => {
    const e = error as { error?: { message?: string; http_code?: number }; message?: string };
    const msg = e?.error?.message ?? e?.message ?? 'Unknown error';
    return e?.error?.http_code ? `${msg} (HTTP ${e.error.http_code})` : msg;
};

/** Ping Cloudinary and remember the result. Never throws. */
const pingCloudinary = (): Promise<CloudinaryStatus> => {
    if (inFlight) return inFlight;
    inFlight = cloudinary.api
        .ping()
        .then((): CloudinaryStatus => ({ state: 'ok', checkedAt: new Date().toISOString() }))
        .catch((error: unknown): CloudinaryStatus => ({
            state: 'error',
            checkedAt: new Date().toISOString(),
            message: describeError(error),
        }))
        .then((status) => {
            lastStatus = status;
            inFlight = null;
            return status;
        });
    return inFlight;
};

/**
 * Current Cloudinary status for the health page. Re-pings at most every five
 * minutes so refreshing the page doesn't spend Cloudinary Admin API quota.
 */
export const getCloudinaryStatus = async (): Promise<CloudinaryStatus> => {
    if (!isCloudinaryConfigured) return { state: 'not_configured', message: 'Cloudinary credentials are missing' };
    if (env.NODE_ENV === 'test') return lastStatus;
    const age = lastStatus.checkedAt ? Date.now() - new Date(lastStatus.checkedAt).getTime() : Infinity;
    return age < RECHECK_AFTER_MS ? lastStatus : pingCloudinary();
};

// Validate Cloudinary configuration
const validateCloudinaryConfig = () => {
    const missing = (
        [
            ['CLOUDINARY_CLOUD_NAME', env.CLOUDINARY_CLOUD_NAME],
            ['CLOUDINARY_API_KEY', env.CLOUDINARY_API_KEY],
            ['CLOUDINARY_API_SECRET', env.CLOUDINARY_API_SECRET],
        ] as const
    )
        .filter(([, value]) => !value)
        .map(([key]) => key);

    if (missing.length > 0) {
        logger.warn('Cloudinary credentials not configured. Image uploads will fail.');
        logger.warn({ missing }, 'Missing Cloudinary environment variables');
        return false;
    }

    // Test the configuration (skip in tests: no network in unit runs).
    if (env.NODE_ENV === 'test') {
        return true;
    }
    // ping() returns a promise even when given a callback, and it rejects on
    // bad credentials or a Cloudinary outage. Left unhandled, that rejection
    // hit the process-level unhandledRejection handler and shut the API down
    // at boot — so a Cloudinary problem took the whole API offline. Uploads
    // failing is the right blast radius, not the server.
    void pingCloudinary().then((status) =>
        status.state === 'ok'
            ? logger.info('Cloudinary configuration is valid')
            : logger.error({ message: status.message }, 'Cloudinary configuration test failed — image uploads will fail')
    );

    return true;
};

const isCloudinaryConfigured = validateCloudinaryConfig();

export { isCloudinaryConfigured };
export default cloudinary;
