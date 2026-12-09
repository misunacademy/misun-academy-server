/**
 * Pure planning logic for the lesson data-consistency migration.
 * No DB access here so it can be unit-tested and dry-run against an export.
 */

export interface RawLessonResource {
    _id?: unknown;
    title?: string;
    type?: string;
    url?: string;
    textContent?: string;
    [key: string]: unknown;
}

export interface RawLesson {
    _id: unknown;
    title?: string;
    description?: string;
    videoUrl?: string | null;
    videoDuration?: number | null;
    isPublished?: boolean;
    videoDrmProtected?: boolean;
    videoWatermarked?: boolean;
    resources?: RawLessonResource[];
    [key: string]: unknown;
}

export interface LessonFixPlan {
    set: Record<string, unknown>;
    changes: string[];
    warnings: string[];
}

/** Durations at or above this (seconds) are treated as typos. ~2.7h. */
export const MAX_PLAUSIBLE_DURATION = 10_000;
/** Durations below this (seconds) are flagged as suspicious. */
export const MIN_PLAUSIBLE_DURATION = 120;

const ordinalSuffix = (n: number): string => {
    const lastTwo = n % 100;
    if (lastTwo >= 11 && lastTwo <= 13) return 'th';
    switch (n % 10) {
        case 1: return 'st';
        case 2: return 'nd';
        case 3: return 'rd';
        default: return 'th';
    }
};

/** "21th" -> "21st", "22th" -> "22nd", "11st" -> "11th". Leaves correct ordinals alone. */
export const fixOrdinals = (text: string): string =>
    text.replace(/\b(\d+)(st|nd|rd|th)\b/gi, (match, digits: string, suffix: string) => {
        const correct = ordinalSuffix(Number(digits));
        if (suffix.toLowerCase() === correct) return match;
        return digits + (suffix === suffix.toUpperCase() ? correct.toUpperCase() : correct);
    });

/** Trim and collapse runs of spaces/tabs (and newlines) into one space. */
export const normalizeTitle = (title: string): string =>
    fixOrdinals(title.replace(/\s+/g, ' ').trim());

/** Trim ends and collapse runs of spaces/tabs; keeps intentional inner line breaks. */
export const normalizeDescription = (description: string): string =>
    fixOrdinals(
        description
            .split('\n')
            .map(line => line.replace(/[ \t]+/g, ' ').trim())
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim(),
    );

/**
 * Drive links like drive.google.com/drive/u/3/folders/<id> are bound to the
 * uploader's 4th signed-in Google account and break for students.
 */
export const normalizeResourceUrl = (url: string): string =>
    url.trim().replace(/^(https:\/\/drive\.google\.com\/drive)\/u\/\d+\//, '$1/');

export const planLessonFix = (
    lesson: RawLesson,
    durationOverrides: Record<string, number> = {},
): LessonFixPlan => {
    const set: Record<string, unknown> = {};
    const changes: string[] = [];
    const warnings: string[] = [];
    const id = String(lesson._id);

    // 1. Backfill fields added to the schema later (values = schema defaults).
    if (lesson.isPublished === undefined) {
        set.isPublished = true;
        changes.push('isPublished: <missing> -> true');
    }
    if (lesson.videoDrmProtected === undefined) {
        set.videoDrmProtected = false;
        changes.push('videoDrmProtected: <missing> -> false');
    }
    if (lesson.videoWatermarked === undefined) {
        set.videoWatermarked = false;
        changes.push('videoWatermarked: <missing> -> false');
    }
    if (lesson.videoUrl === undefined || lesson.videoUrl === null) {
        set.videoUrl = '';
        changes.push('videoUrl: <missing> -> ""');
    }

    // 2. Duration: explicit overrides win; otherwise only coerce non-numbers to 0.
    const override = durationOverrides[id];
    const currentDuration = lesson.videoDuration;
    if (override !== undefined) {
        if (!Number.isInteger(override) || override <= 0) {
            throw new Error(`Invalid duration override for ${id}: ${override}`);
        }
        if (override !== currentDuration) {
            set.videoDuration = override;
            changes.push(`videoDuration: ${currentDuration} -> ${override} (override)`);
        }
    } else {
        if (typeof currentDuration !== 'number' || Number.isNaN(currentDuration)) {
            set.videoDuration = 0;
            changes.push(`videoDuration: ${currentDuration} -> 0`);
            warnings.push('videoDuration was not a number; set to 0, needs the real length');
        } else if (currentDuration <= 0) {
            warnings.push(`videoDuration is ${currentDuration}; needs the real length`);
        } else if (currentDuration >= MAX_PLAUSIBLE_DURATION) {
            warnings.push(`videoDuration ${currentDuration}s (~${(currentDuration / 3600).toFixed(1)}h) looks like a typo`);
        } else if (currentDuration < MIN_PLAUSIBLE_DURATION) {
            warnings.push(`videoDuration ${currentDuration}s looks too short`);
        }
    }

    // 3. Text normalization.
    if (typeof lesson.title === 'string') {
        const title = normalizeTitle(lesson.title);
        if (title !== lesson.title) {
            set.title = title;
            changes.push(`title: ${JSON.stringify(lesson.title)} -> ${JSON.stringify(title)}`);
        }
    }
    if (typeof lesson.description === 'string') {
        const description = normalizeDescription(lesson.description);
        if (description !== lesson.description) {
            set.description = description;
            changes.push(`description: ${JSON.stringify(lesson.description)} -> ${JSON.stringify(description)}`);
        }
        if (description === '') warnings.push('description is empty');
    }

    // 4. Resources: fix account-bound Drive URLs, trim; flag duplicates.
    const resources = Array.isArray(lesson.resources) ? lesson.resources : [];
    let resourcesChanged = false;
    const fixedResources = resources.map((resource, i) => {
        if (typeof resource.url !== 'string') return resource;
        const url = normalizeResourceUrl(resource.url);
        if (url === resource.url) return resource;
        resourcesChanged = true;
        changes.push(`resources[${i}].url: ${resource.url} -> ${url}`);
        return { ...resource, url };
    });
    if (resourcesChanged) {
        fixedResources.forEach((resource, i) => {
            if (resource.url !== resources[i].url) set[`resources.${i}.url`] = resource.url;
        });
    }
    const seen = new Map<string, string>();
    for (const resource of fixedResources) {
        if (!resource.url) continue;
        const earlier = seen.get(resource.url);
        if (earlier !== undefined) {
            warnings.push(`resources "${earlier}" and "${resource.title}" share the same URL`);
        } else {
            seen.set(resource.url, String(resource.title));
        }
    }

    return { set, changes, warnings };
};
