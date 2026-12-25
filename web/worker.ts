// Checks and decodes away from the page, so that a large message does not freeze it

import { lint } from '../src/lint.js';
import { DEFAULT_LIMITS, readMessage, walk, type Entity } from '../src/reader/message.js';
import { bytesToBinary, Source } from '../src/reader/source.js';
import type { LintOptions } from '../src/types.js';
import { inspectHeader, inspectPart } from './inspect.js';
import type { Answer, CheckOptions, Request, Response } from './protocol.js';

let bytes = new Uint8Array(0);
let parsed: { text: string; entities: Entity[] } | null = null;

function parse(): { text: string; entities: Entity[] } {
    const source = new Source(bytesToBinary(bytes));
    return { text: source.text, entities: [...walk(readMessage(source, DEFAULT_LIMITS).root)] };
}

function toLintOptions({ allowLf, keys, time }: CheckOptions): LintOptions {
    const options: LintOptions = { allowLf, curTime: time ?? undefined, maxPerRule: 1000 };
    if (Object.keys(keys).length) {
        // names without a pasted record are unknown, which is not the same as missing from DNS
        options.off = ['dkim/key-unavailable'];
        options.resolver = async name => {
            if (!Object.hasOwn(keys, name)) {
                throw new Error('No record was pasted');
            }
            return [[keys[name]]];
        };
    }
    return options;
}

async function answer(request: Request): Promise<Answer> {
    if (request.type === 'check') {
        if (request.bytes) {
            bytes = request.bytes;
            parsed = null;
        }
        return lint(bytes, toLintOptions(request.options));
    }
    const { text, entities } = (parsed ??= parse());
    const entity = entities[request.index] as Entity;
    return request.type === 'header' ? inspectHeader(entity, text) : inspectPart(entity, entities[0] as Entity, text);
}

self.addEventListener('message', ({ data }: MessageEvent<Request>) => {
    const reply = (response: Response): void => self.postMessage(response);
    answer(data).then(
        result => reply({ id: data.id, answer: result }),
        (error: unknown) => reply({ id: data.id, error: String(error) })
    );
});
