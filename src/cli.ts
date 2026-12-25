#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { describeRule, formatJson, formatReference, formatText, isRuleId, lint, listRules, resolverFromCache, ruleGroups, version } from './index.js';
import { printable, toPrintableJson } from './report/text.js';
import { rulesMatching } from './rfc/citations.js';
import type { DnsCache, LintOptions, LintResult } from './index.js';

const HELP = `Usage: eml-lint [options] <file...>

Checks email messages (.eml files) against the RFCs.
Reads standard input when there is no file, or when the file is -

Output
  --format <text|json>   How to print the findings, default text
  --quiet                Print errors only
  --no-color             Print without colors
  --explain <rule>       Print a rule with the RFC paragraphs behind it
  --list-rules           Print all rules

Rules
  --on <rule>            Turn on a rule that is off by default, can be repeated
  --off <rule>           Turn off a rule or a group of rules, can be repeated
  --allow-lf             Accept files that use LF line endings
  --max-warnings <n>     Exit with 1 when there are more warnings than this

DKIM and ARC
  --dns                  Look up the keys in DNS to verify signatures
  --dns-cache <file>     Take DNS answers from a JSON file, without the network
  --time <timestamp>     Verify as of this time, in seconds since 1970

  --version, --help

Exit code: 0 no errors, 1 errors found, 2 wrong usage or a file that cannot be read`;

const OPTIONS = {
    format: { type: 'string', default: 'text' },
    quiet: { type: 'boolean', default: false },
    color: { type: 'boolean' },
    'no-color': { type: 'boolean' },
    explain: { type: 'string' },
    'list-rules': { type: 'boolean' },
    on: { type: 'string', multiple: true },
    off: { type: 'string', multiple: true },
    'allow-lf': { type: 'boolean' },
    'max-warnings': { type: 'string' },
    dns: { type: 'boolean' },
    'dns-cache': { type: 'string' },
    time: { type: 'string' },
    version: { type: 'boolean', short: 'v' },
    help: { type: 'boolean', short: 'h' }
} satisfies ParseArgsConfig['options'];

class UsageError extends Error {}

type Values = ReturnType<typeof readArguments>['values'];

function readArguments(args: string[]) {
    try {
        return parseArgs({ args, options: OPTIONS, allowPositionals: true });
    } catch (error) {
        throw new UsageError((error as Error).message);
    }
}

function readNumber(name: string, value: string | undefined): number | undefined {
    if (value !== undefined && !/^\d{1,12}$/.test(value)) {
        throw new UsageError(`--${name} needs a whole number, not "${value}"`);
    }
    return value === undefined ? undefined : Number(value);
}

async function readCache(path: string): Promise<DnsCache> {
    try {
        const cache: unknown = JSON.parse(await readFile(path, 'utf8'));
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            throw new Error('it is not a JSON object');
        }
        return cache as DnsCache;
    } catch (error) {
        throw new UsageError(printable(`Cannot read the DNS cache ${path}: ${(error as Error).message}`));
    }
}

const ruleNotFound = (id: string): UsageError => new UsageError(`There is no rule "${id}", see --list-rules`);

async function readOptions(values: Values): Promise<LintOptions> {
    const seconds = readNumber('time', values.time);
    const unknown = [...(values.on ?? []), ...(values.off ?? [])].find(id => !rulesMatching(id).length);
    if (unknown !== undefined) {
        throw ruleNotFound(unknown);
    }
    return {
        allowLf: values['allow-lf'],
        on: values.on,
        off: values.off,
        dns: values.dns,
        resolver: values['dns-cache'] === undefined ? undefined : resolverFromCache(await readCache(values['dns-cache'])),
        curTime: seconds === undefined ? undefined : seconds * 1000
    };
}

async function readStandardInput(): Promise<Uint8Array> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
}

async function readInput(path: string): Promise<Uint8Array> {
    if (path === '-') {
        return readStandardInput();
    }
    if ((await stat(path)).isDirectory()) {
        throw new Error('it is a directory');
    }
    return readFile(path);
}

function explain(id: string): string {
    if (!isRuleId(id)) {
        throw ruleNotFound(id);
    }
    const { title, severity, optional, citations } = describeRule(id);
    const paragraphs = citations.map(citation => {
        const heading = `${formatReference(citation)} (${citation.sectionTitle})`;
        return `${heading}\n${citation.url}\n\n${citation.text.replace(/^/gm, '    ')}`;
    });
    return [`${id} (${severity}${optional ? ', off by default' : ''})\n${title}`, ...paragraphs].join('\n\n');
}

function listAll(): string {
    const rules = listRules();
    const width = Math.max(...rules.map(({ id }) => id.length));
    const describe = (group: string): string[] =>
        rules
            .filter(rule => rule.group === group)
            .map(({ id, severity, title, optional }) => `  ${id.padEnd(width)}  ${severity.padEnd(7)}  ${title}${optional ? ' (off by default)' : ''}`);
    return ruleGroups.map(({ id, title }) => [title, ...describe(id)].join('\n')).join('\n\n');
}

function useColor(values: Values): boolean {
    return !values['no-color'] && (values.color ?? (process.stdout.isTTY && !process.env.NO_COLOR));
}

const print = (text: string): void => {
    process.stdout.write(`${text}\n`);
};

// Errors can have file names in them, which are not safe to print either
const printError = (text: string): void => {
    process.stderr.write(`${text.split('\n').map(printable).join('\n')}\n`);
};

async function lintFiles(paths: string[], values: Values): Promise<number> {
    const options = await readOptions(values);
    const maxWarnings = readNumber('max-warnings', values['max-warnings']);
    const files: { path: string; result: LintResult }[] = [];
    let unreadable = false;
    for (const path of paths) {
        const name = path === '-' ? '<stdin>' : path;
        let input: Uint8Array;
        try {
            input = await readInput(path);
        } catch (error) {
            printError(printable(`Cannot read ${name}: ${(error as Error).message}`));
            unreadable = true;
            continue;
        }
        const result = await lint(input, options);
        files.push({ path: name, result });
        if (values.format === 'text') {
            print(formatText(name, result, { color: useColor(values), quiet: values.quiet }));
        }
    }
    if (values.format === 'json') {
        print(toPrintableJson(formatJson(files)));
    }
    if (unreadable) {
        return 2;
    }
    const warnings = files.reduce((sum, { result }) => sum + result.warnings, 0);
    const failed = files.some(({ result }) => result.errors > 0) || (maxWarnings !== undefined && warnings > maxWarnings);
    return failed ? 1 : 0;
}

async function main(): Promise<number> {
    const { values, positionals } = readArguments(process.argv.slice(2));
    if (values.help) {
        print(HELP);
        return 0;
    }
    if (values.version) {
        print(version);
        return 0;
    }
    if (values['list-rules']) {
        print(listAll());
        return 0;
    }
    if (values.explain !== undefined) {
        print(explain(values.explain));
        return 0;
    }
    if (values.format !== 'text' && values.format !== 'json') {
        throw new UsageError(`--format can be text or json, not "${values.format}"`);
    }
    if (!positionals.length && process.stdin.isTTY) {
        print(HELP);
        return 2;
    }
    return lintFiles(positionals.length ? positionals : ['-'], values);
}

// A reader such as head may close the pipe early
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    process.exit(error.code === 'EPIPE' ? 0 : 2);
});

main().then(
    code => {
        process.exitCode = code;
    },
    (error: unknown) => {
        const isUsage = error instanceof UsageError;
        printError(isUsage ? `${error.message}\nTry eml-lint --help` : String((error as Error).stack));
        process.exitCode = 2;
    }
);
