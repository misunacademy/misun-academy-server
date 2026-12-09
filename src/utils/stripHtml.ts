// Plain-text fields (quiz description/instructions) are authored in a
// <textarea>, never as HTML. Strip any markup on the way in so stored data
// can't carry script even if a client renders it as HTML. Rendering as text
// on the client is still the primary defence; this is defence in depth.
export const stripHtml = (value: string): string =>
    value
        .replace(/<(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<\/?[a-z!][^>]*>/gi, '')
        .replace(/[<>]/g, '')
        .trim();
