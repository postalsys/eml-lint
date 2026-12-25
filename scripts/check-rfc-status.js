// Reports cited RFCs that have been replaced by a newer one. Runs on a schedule, because a rule can
// become outdated without any change here.

import { readCatalog } from './read-catalog.js';

// Obsolete, but still the right source for the rules that cite them. Give a reason for each.
const ACCEPTED = {};

const cited = new Set(readCatalog().rules.flatMap(({ citations }) => citations.map(({ rfc }) => rfc)));

const response = await fetch('https://www.rfc-editor.org/rfc-index.xml');
if (!response.ok) {
    throw new Error(`rfc-index.xml: HTTP ${response.status}`);
}
const replaced = new Map();
for (const [, entry] of (await response.text()).matchAll(/<rfc-entry>([\s\S]*?)<\/rfc-entry>/g)) {
    const number = Number(/<doc-id>RFC(\d+)<\/doc-id>/.exec(entry)?.[1]);
    const by = /<obsoleted-by>([\s\S]*?)<\/obsoleted-by>/.exec(entry)?.[1];
    if (by) {
        replaced.set(number, [...by.matchAll(/RFC0*(\d+)/g)].map(match => match[1]).join(', '));
    }
}
if (!replaced.size) {
    throw new Error('rfc-index.xml has another format than expected');
}
const outdated = [...cited].filter(number => replaced.has(number) && !(number in ACCEPTED)).sort((a, b) => a - b);
outdated.forEach(number => console.error(`RFC ${number} is obsoleted by RFC ${replaced.get(number)}`));
console.log(`${cited.size} cited RFCs, ${outdated.length} of them obsolete`);
process.exitCode = outdated.length ? 1 : 0;
