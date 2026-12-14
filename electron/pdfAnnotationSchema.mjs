const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const str = (value, max) => typeof value === 'string' && value.length <= max;
const point = value => object(value) && finite(value.x, 0, 1e7) && finite(value.y, 0, 1e7);
const colors = (value, count) => Array.isArray(value) && value.length === count && value.every(color);
const rect = value => object(value) && Number.isInteger(value.x) && finite(value.x, -100000, 100000)
    && Number.isInteger(value.y) && finite(value.y, -100000, 100000)
    && Number.isInteger(value.width) && finite(value.width, 420, 20000)
    && Number.isInteger(value.height) && finite(value.height, 300, 20000);

export function validPdfAnnotations(data, pages, allowMissingDisplaySettings = false) {
    if (!object(data) || !object(data.settings)) return false;
    const { postIts, highlights, settings } = data;
    const ids = new Set();
    function entry(value) {
        if (!object(value) || !str(value.id, 128) || !value.id || ids.has(value.id)
            || !Number.isInteger(value.page) || !finite(value.page, 1, pages)) return false;
        ids.add(value.id);
        return true;
    }
    const notesValid = Array.isArray(postIts) && postIts.length <= 10000 && postIts.every(note =>
        entry(note) && point(note) && finite(note.width, 0.001, 1e7) && finite(note.height, 0.001, 1e7)
        && str(note.title, 50000) && Array.isArray(note.runs) && note.runs.length <= 50000
        && note.runs.every(run => object(run) && str(run.text, 500000)
            && (run.bold === undefined || typeof run.bold === 'boolean')
            && (run.italic === undefined || typeof run.italic === 'boolean')
            && (run.color === undefined || color(run.color)))
        && Array.isArray(note.icons) && note.icons.length <= 4 && new Set(note.icons).size === note.icons.length
        && note.icons.every(icon => ['lights', 'sfx', 'music', 'notes'].includes(icon))
        && finite(note.fontSize, 6, 96) && color(note.background) && finite(note.opacity, 0, 100)
        && (note.linkTarget === undefined || point(note.linkTarget)));
    const strokesValid = Array.isArray(highlights) && highlights.length <= 50000 && highlights.every(stroke =>
        entry(stroke) && point(stroke.start) && point(stroke.end) && stroke.start.y === stroke.end.y
        && Math.abs(stroke.start.x - stroke.end.x) >= 1 && color(stroke.color)
        && finite(stroke.thickness, 6, 28) && finite(stroke.opacity, 0, 1));
    return notesValid && strokesValid
        && ((allowMissingDisplaySettings && settings.mode === undefined) || ['light', 'night'].includes(settings.mode))
        && ((allowMissingDisplaySettings && settings.brightness === undefined) || finite(settings.brightness, 30, 100))
        && finite(settings.zoom, 0.01, 100) && typeof settings.fitWidth === 'boolean'
        && rect(settings.window) && object(settings.palettes)
        && colors(settings.palettes.background, 4) && colors(settings.palettes.ink, 3) && colors(settings.palettes.highlight, 4)
        && finite(settings.highlightThickness, 6, 28)
        && (settings.teleprompter === undefined || (object(settings.teleprompter)
            && (settings.teleprompter.speed === undefined || finite(settings.teleprompter.speed, 0.01, 100))));
}

export const maxSidecarBytes = 32 * 1024 * 1024;
export const matches = (document, identity) => document.pdf.sha256 === identity.sha256 && document.pdf.pages === identity.pages;

export function parsePdfAnnotationSidecar(text, allowMissingDisplaySettings = false) {
    try {
        const parsed = JSON.parse(text);
        if (parsed?.format === 'attozero-pdf-annotations' && parsed.version !== 1) return { status: 'blocked' };
        if (parsed?.format !== 'attozero-pdf-annotations' || !object(parsed.pdf)
            || typeof parsed.pdf.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.pdf.sha256)
            || !Number.isInteger(parsed.pdf.pages) || !finite(parsed.pdf.pages, 1, 1000000)
            || !validPdfAnnotations(parsed, parsed.pdf.pages, allowMissingDisplaySettings)) return { status: 'corrupt' };
        return { status: 'valid', data: parsed };
    } catch {
        return { status: 'corrupt' };
    }
}
