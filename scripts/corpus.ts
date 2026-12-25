// Runs the linter on the Synthetic Email Corpus and compares it with other opinions:
// the manifest of the corpus (structure and quirks), the kind of each mutation, and mailauth.
//
//   npm run test:corpus                      the pinned release, downloaded to .corpus/ when missing
//   npm run test:corpus -- --sample <dir>    only the sample in a checkout of the corpus repository
//   npm run test:corpus -- --update          accept changed counts and write them to the baseline
//
// The corpus: https://github.com/postalsys/synthetic-email-corpus, CC BY 4.0

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { authenticate } from 'mailauth';
import { lint, resolverFromCache, type DnsCache, type LintResult, type MessagePart } from '../src/index.js';

const VERSION = 'v1.0.2';
const PACK_SHA256 = '6c548ce05fa665b658729a3059d5d6f0e7ee46a04e76ef5b1209d1eb03148e8e';
const DNS_SHA256 = 'ad0a11b08741772035e7e10075cb4bc21bef6f10f3e003e18b9887c884545109';
const REPOSITORY = 'postalsys/synthetic-email-corpus';
const MAX_MILLISECONDS = 5000;
// The time all signatures are checked at, which makes the results repeatable
const NOW = new Date('2026-08-01T00:00:00Z');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, '.corpus');
const baselineFile = path.join(root, 'test', 'corpus-baseline.json');

interface Entry {
    id: string;
    file: string;
    skeleton?: string;
    features?: string[];
    mutation?: string;
}

interface Stats {
    messages: number;
    signatures: number;
    /** Files with a finding, per rule */
    files: Record<string, number>;
    problems: string[];
}

interface Corpus {
    entries: Entry[];
    read(file: string): Buffer;
    dns: DnsCache;
}

// quirk of the manifest: rules of which one has to be reported
const QUIRKS: Record<string, string[]> = {
    'quirk:preamble-text': ['multipart/preamble-epilogue'],
    'quirk:epilogue-text': ['multipart/preamble-epilogue'],
    'quirk:qp-lowercase-hex': ['encoding/qp-lowercase-hex'],
    'quirk:qp-invalid-escape': ['encoding/qp-invalid-escape'],
    'quirk:qp-long-lines': ['encoding/qp-line-length'],
    'quirk:b64-bad-chars': ['encoding/base64-chars'],
    'quirk:missing-close-boundary': ['multipart/close-delimiter', 'multipart/no-parts'],
    'quirk:body-line-over-998': ['format/line-length-max', 'encoding/qp-line-length', 'encoding/base64-line-length'],
    'quirk:header-line-over-998': ['format/line-length-max', 'encword/length', 'encword/line-length', 'encword/in-parameter'],
    'quirk:no-date': ['header/required-fields'],
    'quirk:no-message-id': ['ident/message-id-missing'],
    'quirk:bare-cr': ['format/bare-cr-lf'],
    'quirk:nul-byte': ['format/control-chars', 'header/obsolete-syntax', 'header/name-chars'],
    'quirk:malformed-header-line': ['header/unparsable-line', 'format/header-body-separator', 'header/name-chars']
};

const MUTATIONS: Record<string, string[]> = {
    'nul-byte': ['format/control-chars', 'encoding/qp-raw-octets', 'encoding/base64-chars'],
    'broken-qp': ['encoding/qp-invalid-escape'],
    'bare-lf': ['format/bare-cr-lf'],
    'mixed-line-endings': ['format/bare-cr-lf'],
    'header-line-over-998': ['format/line-length-max'],
    'duplicate-headers': ['header/max-occurrences'],
    'raw-8bit-subject': ['header/raw-8bit', 'header/utf8-needs-smtputf8'],
    'missing-boundary-param': ['multipart/boundary-missing'],
    'broken-base64': ['encoding/base64-chars'],
    'missing-close-boundary': ['multipart/close-delimiter']
};

const readLines = (text: string): Entry[] =>
    text
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as Entry);

async function download(url: string, target: string): Promise<void> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`${url}: HTTP ${response.status}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.part`, Buffer.from(await response.arrayBuffer()));
    fs.renameSync(`${target}.part`, target);
}

// Lines of a binary part may have any length
const hasBinary = (part: MessagePart): boolean => part.encoding === 'binary' || part.children.some(hasBinary);

function toDnsCache(fixture: { type: string; name: string; content: string }[]): DnsCache {
    const result: Record<string, Record<string, string[][]>> = {};
    for (const { type, name, content } of fixture) {
        const types = (result[name.toLowerCase()] ??= {});
        (types[type] ??= []).push([content]);
    }
    return result;
}

function readVerified(file: string, sha256: string): Buffer {
    const data = fs.readFileSync(file);
    if (createHash('sha256').update(data).digest('hex') !== sha256) {
        throw new Error(`${file} has the wrong checksum, delete it to download it again`);
    }
    return data;
}

async function openPack(): Promise<Corpus> {
    const file = path.join(cache, `synthetic-email-corpus-${VERSION}.messages.zst`);
    const dnsFile = path.join(cache, `dns-fixture-${VERSION}.json`);
    if (!fs.existsSync(file)) {
        await download(`https://github.com/${REPOSITORY}/releases/download/${VERSION}/${path.basename(file)}`, file);
    }
    if (!fs.existsSync(dnsFile)) {
        await download(`https://raw.githubusercontent.com/${REPOSITORY}/${VERSION}/manifest/dns-fixture.json`, dnsFile);
    }
    const packed = readVerified(file, PACK_SHA256);
    const dns = readVerified(dnsFile, DNS_SHA256);
    // the layout is described in tools/read-pack.mjs of the corpus
    // Node.js 22.15 or newer, the types are those of Node.js 20
    const { zstdDecompressSync } = zlib as unknown as { zstdDecompressSync(data: Buffer): Buffer };
    const data = zstdDecompressSync(packed);
    const length = data.readUInt32LE(8);
    const index = JSON.parse(data.toString('utf8', 12, 12 + length)) as { files: { name: string; offset: number; size: number }[] };
    const files = new Map(index.files.map(({ name, offset, size }) => [name, data.subarray(12 + length + offset, 12 + length + offset + size)]));
    const read = (name: string): Buffer => files.get(name) as Buffer;
    return {
        entries: [...readLines(read('manifest/corpus.jsonl').toString()), ...readLines(read('manifest/mutations.jsonl').toString())],
        read,
        dns: toDnsCache(JSON.parse(dns.toString()))
    };
}

function openSample(directory: string): Corpus {
    const sample = path.join(directory, 'sample');
    const names = new Set(fs.readdirSync(path.join(sample, 'messages')));
    const entries = readLines(fs.readFileSync(path.join(directory, 'manifest', 'corpus.jsonl'), 'utf8'));
    return {
        entries: entries.filter(({ file }) => names.has(path.basename(file))),
        read: file => fs.readFileSync(path.join(sample, file)),
        dns: toDnsCache(JSON.parse(fs.readFileSync(path.join(directory, 'manifest', 'dns-fixture.json'), 'utf8')))
    };
}

// The notation of the manifest: multipart/mixed(text/plain,message/rfc822[text/plain])
function skeletonOf(part: MessagePart): string {
    const children = part.children.map(skeletonOf).join(',');
    // what is inside of a message/global is not in the manifest
    return part.type + (!children || part.type === 'message/global' ? '' : part.type.startsWith('multipart/') ? `(${children})` : `[${children}]`);
}

function checkRanges(result: LintResult, size: number): string[] {
    return result.findings
        .filter(({ offset, length, line, column }) => offset < 0 || length < 0 || offset + length > size || line < 1 || column < 1)
        .map(({ rule, offset }) => `${rule} at ${offset} is outside of the file`);
}

// What mailauth says about each signature, in the words of our own results
async function compareSignatures(message: Buffer, result: LintResult, dns: DnsCache): Promise<string[]> {
    const resolver = resolverFromCache(dns);
    const theirs = await authenticate(message, { trustReceived: false, resolver: resolver as never, curTime: NOW, minBitLength: 1024 } as never);
    const problems: string[] = [];
    const ours = result.signatures.filter(({ kind }) => kind === 'dkim');
    const others = (theirs.dkim?.results ?? []).filter(entry => entry.signingDomain);
    ours.forEach((signature, index) => {
        const other = others[index];
        const passes = other?.status.result === 'pass';
        if ((signature.status === 'pass') !== passes) {
            problems.push(
                `DKIM of ${signature.domain}: ${signature.status} (${signature.reason ?? ''}), mailauth says ${other?.status.result} (${other?.status.comment ?? ''})`
            );
        }
    });
    const seals = result.signatures.filter(({ kind }) => kind !== 'dkim');
    const chain = !seals.length ? 'none' : seals.every(({ status }) => status === 'pass') ? 'pass' : 'fail';
    const theirChain = theirs.arc ? theirs.arc.status.result : 'none';
    if ((chain === 'pass') !== (theirChain === 'pass')) {
        problems.push(`ARC: ${chain}, mailauth says ${theirChain} (${theirs.arc ? theirs.arc.status.comment : ''})`);
    }
    return problems;
}

async function checkEntry(corpus: Corpus, entry: Entry, stats: Stats): Promise<void> {
    const message = corpus.read(entry.file);
    const problem = (text: string): void => void stats.problems.push(`${entry.id}: ${text}`);
    const start = performance.now();
    const result = await lint(message, { on: ['trace/received-ipv6'], resolver: resolverFromCache(corpus.dns), curTime: NOW });
    const time = performance.now() - start;
    if (time > MAX_MILLISECONDS) {
        problem(`took ${Math.round(time)} ms`);
    }
    checkRanges(result, message.length).forEach(problem);
    // an invalid type such as "/octet-stream" is text/plain to us, RFC 2045 section 5.2
    const skeleton = entry.skeleton?.replace(/(?<=[(,[])\/[^,)\]]*/g, 'text/plain').replace(/\s+[^,()[\]]+/g, '');
    if (skeleton && skeletonOf(result.structure) !== skeleton) {
        problem(`the structure is ${skeletonOf(result.structure)}, the manifest says ${skeleton}`);
    }
    const expected = entry.mutation
        ? [[entry.mutation, MUTATIONS[entry.mutation]] as const]
        : (entry.features ?? []).map(name => [name, QUIRKS[name]] as const);
    for (const [name, rules] of expected) {
        const isExempt = name === 'quirk:body-line-over-998' && hasBinary(result.structure);
        if (rules && !isExempt && !rules.some(rule => rule in result.totals)) {
            problem(`${name} did not give ${rules.join(' or ')}`);
        }
    }
    if (result.signatures.length) {
        stats.signatures += result.signatures.length;
        (await compareSignatures(message, result, corpus.dns)).forEach(problem);
    }
    stats.messages++;
    for (const rule of Object.keys(result.totals)) {
        stats.files[rule] = (stats.files[rule] ?? 0) + 1;
    }
}

async function runShard(corpus: Corpus, shard: number, shards: number): Promise<Stats> {
    const stats: Stats = { messages: 0, signatures: 0, files: {}, problems: [] };
    for (let i = shard; i < corpus.entries.length; i += shards) {
        const entry = corpus.entries[i] as Entry;
        try {
            await checkEntry(corpus, entry, stats);
        } catch (error) {
            stats.problems.push(`${entry.id}: ${(error as Error).stack}`);
        }
    }
    return stats;
}

function startShard(shard: number, shards: number): Promise<Stats> {
    return new Promise((resolve, reject) => {
        const args = [...process.execArgv, fileURLToPath(import.meta.url), '--shard', `${shard}/${shards}`];
        const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
        let output = '';
        child.stdout.on('data', chunk => (output += chunk));
        child.on('close', code => (code === 0 ? resolve(JSON.parse(output) as Stats) : reject(new Error(`shard ${shard} exited with ${code}`))));
    });
}

function merge(parts: Stats[]): Stats {
    const total: Stats = { messages: 0, signatures: 0, files: {}, problems: [] };
    for (const part of parts) {
        total.messages += part.messages;
        total.signatures += part.signatures;
        total.problems.push(...part.problems);
        for (const [rule, count] of Object.entries(part.files)) {
            total.files[rule] = (total.files[rule] ?? 0) + count;
        }
    }
    return total;
}

const { values } = parseArgs({ options: { sample: { type: 'string' }, shard: { type: 'string' }, update: { type: 'boolean' } } });

if (values.shard) {
    const [shard, shards] = values.shard.split('/').map(Number) as [number, number];
    process.stdout.write(JSON.stringify(await runShard(await openPack(), shard, shards)));
} else {
    const baselineKey = values.sample ? 'sample' : VERSION;
    let stats: Stats;
    if (values.sample) {
        stats = await runShard(openSample(values.sample), 0, 1);
    } else {
        await openPack();
        // half of the processors, and no more than the memory for the unpacked corpus allows
        const shards = Math.max(1, Math.min(Math.floor(os.availableParallelism() / 2), Math.floor(os.totalmem() / 4e9)));
        stats = merge(await Promise.all(Array.from({ length: shards }, (_, shard) => startShard(shard, shards))));
    }
    const files = Object.fromEntries(Object.entries(stats.files).sort(([a], [b]) => (a < b ? -1 : 1)));
    const baselines = (fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : {}) as Record<string, Record<string, number>>;
    const baseline = baselines[baselineKey] ?? {};
    const changes = [...new Set([...Object.keys(files), ...Object.keys(baseline)])].filter(rule => files[rule] !== baseline[rule]);
    if (values.update) {
        fs.writeFileSync(baselineFile, `${JSON.stringify({ ...baselines, [baselineKey]: files }, null, 4)}\n`);
    } else {
        changes.forEach(rule => stats.problems.push(`${rule}: ${files[rule] ?? 0} files have it, the baseline says ${baseline[rule] ?? 0}`));
    }
    stats.problems.slice(0, 200).forEach(text => console.log(text));
    console.log(`${stats.messages} messages, ${stats.signatures} signatures, ${stats.problems.length} problems`);
    process.exitCode = stats.problems.length ? 1 : 0;
}
