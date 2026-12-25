import type { LintResult } from '../types.js';

export interface JsonReport {
    /** Version of this format */
    version: 1;
    files: ({ path: string } & LintResult)[];
}

/** The report as described in schema.json */
export function formatJson(files: readonly { path: string; result: LintResult }[]): JsonReport {
    return { version: 1, files: files.map(({ path, result }) => ({ path, ...result })) };
}
