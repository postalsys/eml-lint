import { formatReference } from '../rfc/citations.js';
import type { Finding, LintResult, Severity } from '../types.js';

export interface TextOptions {
    color?: boolean | undefined;
    /** Leave out warnings and notes */
    quiet?: boolean | undefined;
}

const COLORS: Record<Severity, number> = { error: 31, warning: 33, note: 36 };
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

// File names and messages come from outside, and must not be able to control the terminal or the order of the text
export const printable = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '?');

export function formatText(path: string, result: LintResult, { color = false, quiet = false }: TextOptions = {}): string {
    const paint = (code: number, text: string): string => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
    const findings = result.findings.filter(({ severity }) => !quiet || severity === 'error');
    const positions = findings.map(({ line, column }) => `${line}:${column}`);
    const width = Math.max(0, ...positions.map(({ length }) => length));
    const indent = ' '.repeat(width + 4);

    const describe = (finding: Finding, position: string): string[] => {
        const { severity, message, found, expected, rfc, rule } = finding;
        const lines = [`  ${paint(2, position.padStart(width))}  ${paint(COLORS[severity], severity.padEnd(7))}  ${printable(message)}`];
        if (found) {
            lines.push(`${indent}found:    ${printable(found)}`);
        }
        if (expected) {
            lines.push(`${indent}expected: ${printable(expected)}`);
        }
        lines.push(`${indent}${paint(2, `${formatReference(rfc)}: "${rfc.quote}"`)}`, `${indent}${paint(2, `${rule}  ${rfc.url}`)}`);
        return lines;
    };

    const total = quiet ? result.errors : result.errors + result.warnings + result.notes;
    const counts = [plural(result.errors, 'error'), plural(result.warnings, 'warning')];
    if (result.notes) {
        counts.push(plural(result.notes, 'note'));
    }
    const hidden = total > findings.length ? ` (${total - findings.length} more of the same kinds are not listed)` : '';
    const summary = result.errors + result.warnings + result.notes ? counts.join(', ') : 'No problems found';
    const output = [paint(1, printable(path)), ...findings.flatMap((finding, index) => describe(finding, positions[index] as string)), `  ${summary}${hidden}`];
    if (result.truncated) {
        output.push('  The message is too large to check all of it');
    }
    return output.join('\n');
}
