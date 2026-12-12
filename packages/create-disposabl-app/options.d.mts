type Selection = { platforms: string[]; features: string[] };
export const choices: Selection;
export const defaults: Selection;
export function normalizeOptions(options?: Partial<Selection>): Selection;
