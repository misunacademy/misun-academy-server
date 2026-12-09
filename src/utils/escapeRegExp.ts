// Escape user input before embedding it in a MongoDB $regex. Prevents
// regex-injection / ReDoS via crafted search strings.
export const escapeRegExp = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Turn an untrusted search query value into a safe, bounded regex source.
 * Returns '' for non-strings (e.g. `?search[]=a&search[]=b` arrays), empty
 * input, or whitespace — callers should skip the filter in that case.
 */
export const toSearchPattern = (value: unknown, maxLength = 100): string =>
    typeof value === 'string' ? escapeRegExp(value.trim().slice(0, maxLength)) : '';
