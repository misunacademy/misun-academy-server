import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import type { AnyBulkWriteOperation, Document } from 'mongodb';
import { LessonModel } from '../modules/Lesson/lesson.model.js';
import { migrationTracker } from '../services/migrationTracker.js';
import { isDirectRun, requireMigrationConfirm } from './runGuard.js';
import { planLessonFix, RawLesson } from './lessonDataFixes.js';

/**
 * Lesson data-consistency migration.
 *
 * Fixes:
 *   - backfills isPublished / videoDrmProtected / videoWatermarked / videoUrl
 *     on lessons created before those fields existed (schema defaults)
 *   - coerces non-numeric videoDuration to 0
 *   - trims/collapses whitespace in title and description, fixes ordinals ("21th" -> "21st")
 *   - strips the /u/<n>/ account segment from Google Drive resource URLs
 *   - applies explicit videoDuration corrections from --durations <file.json>
 *     ({ "<lessonId>": seconds, ... })
 *
 * Only reports (needs a human): zero/implausible durations, empty descriptions,
 * resources in one lesson sharing a URL.
 *
 * Writes bypass mongoose timestamps so updatedAt keeps meaning "last edited by a person".
 *
 * Usage:
 *   pnpm migrate:lessonData                              # dry run against MONGO_URI
 *   pnpm migrate:lessonData --from-json export.json      # dry run against a mongoexport file, no DB
 *   pnpm migrate:lessonData --durations fixes.json       # include duration corrections
 *   CONFIRM_MIGRATION=true pnpm migrate:lessonData --apply
 */

const MIGRATION_ID = '2026-12-04_lesson_data_consistency';

interface Args {
    apply: boolean;
    force: boolean;
    fromJson?: string;
    durations?: string;
}

const parseArgs = (argv: string[]): Args => {
    const args: Args = { apply: false, force: false };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--apply') args.apply = true;
        else if (arg === '--force') args.force = true;
        else if (arg === '--from-json') args.fromJson = argv[++i];
        else if (arg === '--durations') args.durations = argv[++i];
        else throw new Error(`Unknown argument: ${arg}`);
    }
    if (args.apply && args.fromJson) throw new Error('--apply cannot be combined with --from-json');
    return args;
};

/** Turn mongoexport extended JSON ({$oid}, {$date}) into plain values. */
const fromExtendedJson = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fromExtendedJson);
    if (value && typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (typeof obj.$oid === 'string') return obj.$oid;
        if (typeof obj.$date === 'string') return new Date(obj.$date);
        return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fromExtendedJson(v)]));
    }
    return value;
};

const loadDurationOverrides = (path?: string): Record<string, number> => {
    if (!path) return {};
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).map(([id, seconds]) => [id, Number(seconds)]));
};

export const runLessonDataMigration = async (argv = process.argv.slice(2)) => {
    const args = parseArgs(argv);
    const overrides = loadDurationOverrides(args.durations);
    const usingDb = !args.fromJson;

    if (usingDb) {
        const { default: config } = await import('../config/env.js');
        await mongoose.connect(config.MONGO_URI);
    }

    try {
        if (args.apply && !args.force && await migrationTracker.isMigrationApplied(MIGRATION_ID)) {
            console.log(`${MIGRATION_ID} already applied; pass --force to run it again.`);
            return;
        }

        const lessons: RawLesson[] = usingDb
            ? await LessonModel.collection.find({}).toArray() as unknown as RawLesson[]
            : (fromExtendedJson(JSON.parse(readFileSync(args.fromJson!, 'utf8'))) as RawLesson[]);

        const knownIds = new Set(lessons.map(l => String(l._id)));
        const unknownOverrides = Object.keys(overrides).filter(id => !knownIds.has(id));
        if (unknownOverrides.length) {
            throw new Error(`Duration overrides for unknown lessons: ${unknownOverrides.join(', ')}`);
        }

        const ops: AnyBulkWriteOperation<Document>[] = [];
        let warningCount = 0;
        for (const lesson of lessons) {
            const plan = planLessonFix(lesson, overrides);
            if (!plan.changes.length && !plan.warnings.length) continue;

            console.log(`\n${String(lesson._id)}  ${JSON.stringify(lesson.title)}`);
            for (const change of plan.changes) console.log(`  fix   ${change}`);
            for (const warning of plan.warnings) console.log(`  WARN  ${warning}`);
            warningCount += plan.warnings.length;

            if (Object.keys(plan.set).length) {
                ops.push({ updateOne: { filter: { _id: lesson._id as never }, update: { $set: plan.set } } });
            }
        }

        console.log(`\n${lessons.length} lessons scanned, ${ops.length} to update, ${warningCount} warnings need manual review.`);

        if (!args.apply) {
            console.log('Dry run: nothing written. Re-run with CONFIRM_MIGRATION=true and --apply to write.');
            return;
        }

        requireMigrationConfirm('migrateLessonDataConsistency');
        if (ops.length) {
            const result = await LessonModel.collection.bulkWrite(ops, { ordered: false });
            console.log(`Updated ${result.modifiedCount} lessons.`);
        }
        await migrationTracker.recordMigration(MIGRATION_ID);
        console.log(`Recorded ${MIGRATION_ID}.`);
    } finally {
        if (usingDb) await mongoose.disconnect();
    }
};

if (isDirectRun(import.meta.url)) {
    runLessonDataMigration().catch((error) => {
        console.error('Lesson data migration failed:', error);
        process.exitCode = 1;
    });
}
