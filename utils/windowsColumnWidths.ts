export type ColumnLimits = {
    minWidthScaletta: number;
    maxWidthScaletta: number;
    minWidthSfx: number;
    minWidthNote: number;
};

export type ColumnWidths = { two: number; three: { left: number; right: number } };

export const defaultColumnLimits: ColumnLimits = {
    minWidthScaletta: 20, maxWidthScaletta: 50, minWidthSfx: 40, minWidthNote: 15,
};
export const defaultColumnWidths: ColumnWidths = { two: 40, three: { left: 30, right: 25 } };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const widthOr = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function fitColumnWidths(stored: Partial<ColumnWidths> | undefined, limits: ColumnLimits): ColumnWidths {
    const { minWidthScaletta, maxWidthScaletta, minWidthSfx, minWidthNote } = limits;
    const left = clamp(widthOr(stored?.three?.left, defaultColumnWidths.three.left), minWidthScaletta,
        Math.min(maxWidthScaletta, 100 - minWidthSfx - minWidthNote));
    return {
        two: clamp(widthOr(stored?.two, defaultColumnWidths.two), minWidthScaletta, maxWidthScaletta),
        three: { left, right: clamp(widthOr(stored?.three?.right, defaultColumnWidths.three.right), minWidthNote, 100 - left - minWidthSfx) },
    };
}

export function moveColumnDivider(widths: ColumnWidths, divider: 'two' | 'left' | 'right', delta: number, limits: ColumnLimits): ColumnWidths {
    const { minWidthScaletta, maxWidthScaletta, minWidthSfx, minWidthNote } = limits;
    if (divider === 'two') {
        return { ...widths, two: clamp(widths.two + delta, minWidthScaletta, maxWidthScaletta) };
    }
    const { left, right } = widths.three;
    return {
        ...widths,
        three: divider === 'left'
            ? { left: clamp(left + delta, minWidthScaletta, Math.min(maxWidthScaletta, 100 - right - minWidthSfx)), right }
            : { left, right: clamp(right - delta, minWidthNote, 100 - left - minWidthSfx) },
    };
}
