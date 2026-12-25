import type { Resolver } from '../types.js';

/** DNS answers by name and type, in the format of the --dns-cache option of mailauth */
export type DnsCache = Record<string, Record<string, unknown>>;

/** A resolver that answers from a list and never asks the network. Names that are not listed do not exist. */
export function resolverFromCache(cache: DnsCache): Resolver {
    const names = new Map(Object.entries(cache).map(([name, types]) => [name.toLowerCase().replace(/\.$/, ''), types]));
    return async (name, type) => {
        const answer = names.get(name.toLowerCase())?.[type];
        if (answer === undefined) {
            throw Object.assign(new Error(`No answer for ${name}`), { code: 'ENOTFOUND' });
        }
        return answer;
    };
}
