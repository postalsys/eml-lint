// Reads rules/catalog.txt

import fs from 'node:fs';

const LEVELS = { E: 'error', W: 'warning', I: 'note' };

export function readCatalog() {
    const text = fs.readFileSync(new URL('../rules/catalog.txt', import.meta.url), 'utf8');
    const groups = [];
    const rules = [];
    for (const line of text.split('\n')) {
        if (!line.trim() || line.startsWith('#')) {
            continue;
        }
        if (line.startsWith('@')) {
            const [id, title] = line.slice(1).split(' | ');
            groups.push({ id: id.trim(), title: title.trim() });
            continue;
        }
        const variant = /^\s+\+ (.+)$/.exec(line);
        const cells = (variant ? variant[1] : line).split(' | ');
        if (variant) {
            const [name, rfc, ...quote] = cells;
            rules[rules.length - 1].citations.push({ name, rfc: Number(rfc), quote: quote.join(' | ') });
            continue;
        }
        const [id, level, title, rfc, ...quote] = cells;
        if (!LEVELS[level] || rules.some(rule => rule.id === id)) {
            throw new Error(`rules/catalog.txt: bad level or duplicate id in "${line}"`);
        }
        rules.push({
            id,
            group: groups[groups.length - 1].id,
            severity: LEVELS[level],
            title,
            citations: [{ name: 'default', rfc: Number(rfc), quote: quote.join(' | ') }]
        });
    }
    return { groups, rules };
}
