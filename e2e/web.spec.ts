import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const FIELDS = 'Date: Fri, 21 Nov 1997 09:55:06 -0600\r\nFrom: John Doe <jdoe@machine.example>\r\nMessage-ID: <1234@local.machine.example>\r\n';
const CLEAN = `${FIELDS}\r\nThis is a message just to say hello.\r\n`;
const SIGNED = readFileSync(new URL('../test/fixtures/rfc8463.eml', import.meta.url));
const KEY = 'v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=';

const problems = (page: Page) => page.locator('#list article');
const openProblem = (page: Page) => page.locator('#list article.open');

async function open(page: Page, content: string | Buffer, name = 'test.eml'): Promise<void> {
    await page.setInputFiles('#file', { name, mimeType: 'message/rfc822', buffer: Buffer.from(content as string, 'latin1') });
    await expect(page.locator('#name')).toHaveText(name);
}

async function openSample(page: Page): Promise<void> {
    await page.click('#sample');
    await expect(problems(page)).toHaveCount(9);
}

/** Picks a part of the structure and shows it decoded */
async function decode(page: Page, label: string): Promise<void> {
    await page.locator('#tree button', { hasText: label }).first().click();
    await page.click('[data-view=decoded]');
}

// Every test fails when the page gets anything but its own files, or logs an error
test.beforeEach(async ({ page, baseURL }, { annotations }) => {
    const unexpected: string[] = [];
    // not on "request", which also reports what the security policy has stopped
    page.on('response', response => {
        if (!/^(?:blob|data|about):/.test(response.url()) && !response.url().startsWith(baseURL as string)) {
            unexpected.push(response.url());
        }
    });
    page.on('pageerror', error => unexpected.push(String(error)));
    annotations.push({
        type: 'unexpected',
        get description() {
            return unexpected.join('\n');
        }
    });
    await page.goto('/');
});
test.afterEach(({ page: _ }, { annotations }) => {
    expect(annotations.find(({ type }) => type === 'unexpected')?.description).toBe('');
});

test('shows the problems of a message with their RFC paragraph', async ({ page }) => {
    await openSample(page);
    await expect(openProblem(page)).toHaveCount(1);
    await page.locator('#list button', { hasText: 'The weekday is wrong' }).click();
    await expect(openProblem(page)).toContainText('RFC 5322 section 3.3, paragraph 19');
    await expect(openProblem(page).locator('mark')).toContainText('MUST be the day implied by the date');
    await expect(openProblem(page).getByRole('link')).toHaveAttribute('href', 'https://www.rfc-editor.org/rfc/rfc5322.html#section-3.3');
    await expect(page.locator('.row.on .n').first()).toHaveText('12');
    await expect(page.locator('.u.cur')).toHaveText('Thu');
    await expect(page.locator('.lens')).toContainText('Expected: Fri');
    await expect(page.locator('#tree [aria-current]')).toContainText('Message header');
});

test('keeps the panes in step', async ({ page }) => {
    await openSample(page);
    await page.locator('.row [data-finding]', { hasText: /^=e2$/ }).click();
    await expect(openProblem(page)).toContainText('lowercase letters');
    await expect(page.locator('#tree [aria-current]')).toContainText('text/html');
    await expect(page.locator('#crumb')).toHaveText('multipart/mixed \u203a 1 multipart/alternative \u203a 1.1 text/html');
    await page.locator('#tree button', { hasText: 'application/pdf' }).click();
    await expect(page.locator('.row', { hasText: 'application/pdf' })).toBeInViewport();
});

test('works with the keyboard', async ({ page }) => {
    await openSample(page);
    await page.keyboard.press('F8');
    await expect(page.locator('#pos')).toHaveText('2 of 9');
    await page.keyboard.press('Shift+F8');
    await page.keyboard.press('k');
    await expect(page.locator('#pos')).toHaveText('9 of 9');
    await page.keyboard.press('j');
    await expect(page.locator('#pos')).toHaveText('1 of 9');
    await expect(page.locator('#status')).toContainText('1 of 9: error, line 5');
    await page.keyboard.press('ControlOrMeta+f');
    await page.keyboard.type('WOOL SOCKS');
    await expect(page.locator('.found')).toHaveText('wool socks');
    await page.keyboard.press('Enter');
    await expect(page.locator('#find-status')).toHaveText('Line 38');
    await page.keyboard.press('Shift+Enter');
    await expect(page.locator('#find-status')).toHaveText('Line 28');
    await page.keyboard.press('Escape');
    await expect(page.locator('#find-bar')).toBeHidden();
    await expect(page.locator('.found')).toHaveCount(0);
});

test('filters by severity', async ({ page }) => {
    await openSample(page);
    await page.locator('#filters button', { hasText: '8' }).click();
    await expect(problems(page)).toHaveCount(1);
    await expect(page.locator('#pos')).toHaveText('1');
    await expect(page.locator('.u.error')).toHaveCount(0);
    await page.locator('#filters button', { hasText: '1' }).click();
    await expect(page.locator('#list')).toContainText('All problems are filtered out');
});

test('says when there is nothing wrong', async ({ page }) => {
    await open(page, CLEAN);
    await expect(page.locator('#list')).toContainText('No problems found');
    await expect(page.locator('#nav')).toBeHidden();
});

test('decodes headers and parts', async ({ page }) => {
    await openSample(page);
    await decode(page, 'Message header');
    await expect(page.locator('.dec')).toContainText('wool socks from €14 and more');
    await expect(page.locator('.chip.invalid')).toHaveText('Northwind Outfitters');
    await expect(page.locator('.path')).toContainText('From mail.northwind.example (192.0.2.25) to mx.example.com');
    await expect(page.locator('.path')).toContainText('after 1 s');
    await page.locator('#tree button', { hasText: 'text/plain' }).click();
    await expect(page.locator('.dec .body')).toContainText('back in stock from €14.');
    await page.locator('#tree button', { hasText: 'text/html' }).click();
    await expect(page.frameLocator('iframe').locator('h1')).toHaveText('The winter catalogue is here');
    await page.locator('#tree button', { hasText: 'application/pdf' }).click();
    await expect(page.locator('.dec')).toContainText('The content looks like PDF');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save file' }).click()]);
    expect(readFileSync(await download.path(), 'latin1')).toMatch(/^%PDF-/);
});

test('verifies a signature with a pasted key at a given time', async ({ page }) => {
    await open(page, SIGNED);
    await expect(page.locator('#list')).toContainText('No problems found');
    await page.getByRole('button', { name: 'Paste the key' }).click();
    await expect(page.locator('.verdict').first()).toHaveText('Not checked yet');
    const record = page.getByLabel('brisbane._domainkey.football.example.com');
    // the way dig prints it
    await record.fill(`brisbane._domainkey.football.example.com. 300 IN TXT "${KEY.slice(0, 30)}" "${KEY.slice(30)}"`);
    await page.locator('.key [type=submit]').click();
    await expect(page.locator('.verdict').first()).toHaveText('Valid');
    await expect(page.locator('.verdict').nth(1)).toHaveText('Not checked yet');
    await expect(record).toHaveValue(KEY);

    await page.getByLabel('Check as of this time (UTC)').fill('2017-01-01T00:00:00');
    await page.locator('.key [type=submit]').click();
    await expect(problems(page).first()).toContainText('2018-06-10 13:38:29 UTC, which is in the future');

    // the form may still be replaced after the check before
    await expect(async () => {
        await record.fill('v=DKIM1; k=ed25519; p=');
        await page.locator('.key [type=submit]').click();
        await expect(page.locator('.verdict').first()).toHaveText('Not valid', { timeout: 500 });
    }).toPass();
});

test('accepts files with LF line endings', async ({ page }) => {
    await open(page, CLEAN.replace(/\r\n/g, '\n'));
    await expect(problems(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Accept LF in this file' }).click();
    await expect(page.locator('#list')).toContainText('No problems found');
});

test('takes pasted source', async ({ page }) => {
    await page.click('#paste-open');
    await page.fill('#pasted', CLEAN.replace(/\r\n/g, '\n').replace('Fri', 'Mon'));
    await page.getByRole('button', { name: 'Check message' }).click();
    await expect(problems(page)).toHaveCount(1);
    await page.click('#open');
    await page.getByRole('button', { name: 'Back to the open message' }).click();
    await expect(problems(page)).toHaveCount(1);
});

test('takes dropped files and pasted text anywhere', async ({ page }) => {
    await page.evaluate(text => {
        const data = new DataTransfer();
        data.items.add(new File([text], 'dropped.eml'));
        dispatchEvent(new DragEvent('dragenter', { dataTransfer: data }));
        dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    }, CLEAN);
    await expect(page.locator('#name')).toHaveText('dropped.eml');
    await page.evaluate(text => {
        const event = new Event('paste', { bubbles: true });
        Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => text } });
        document.body.dispatchEvent(event);
    }, CLEAN);
    await expect(page.locator('#name')).toHaveText('Pasted message');
});

test('exports reports', async ({ page }) => {
    await openSample(page);
    for (const [name, pattern] of [
        ['JSON report', /^\{\n {4}"version": 1/],
        ['Text report', /^winter-catalogue\.eml\n {2} *5:1 {2}error/]
    ] as const) {
        await page.locator('#export summary').click();
        const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
        expect(readFileSync(await download.path(), 'utf8')).toMatch(pattern);
    }
});

test('explains files it cannot take', async ({ page }) => {
    await page.setInputFiles('#file', { name: 'empty.eml', mimeType: 'message/rfc822', buffer: Buffer.alloc(0) });
    await expect(page.getByRole('alert')).toHaveText('empty.eml is empty.');
});

test('stays usable with a message of 25 MB', async ({ page }) => {
    const line = `${'A'.repeat(76)}\r\n`;
    const start = `${FIELDS}MIME-Version: 1.0\r\nContent-Type: application/zip\r\nContent-Transfer-Encoding: base64\r\n\r\n`;
    await open(page, `${start}${line.repeat(320000)}!\r\n`);
    await expect(problems(page)).toHaveCount(1);
    expect(await page.locator('.row').count()).toBeLessThan(300);
    await expect(page.locator('.row.on')).toBeInViewport();
    await page.locator('#center').evaluate(element => (element.scrollTop = element.scrollHeight / 2));
    await expect(page.locator('.row .n', { hasText: /^160\d{3}$/ }).first()).toBeAttached();
});

test('shows long lines, control characters and invalid bytes', async ({ page }) => {
    await open(page, `${FIELDS}X-Test: a\x01b\r\n\r\n${'long '.repeat(300)}\r\n\xe4\tb\r\n`);
    await expect(page.locator('.ctl')).toHaveText('\u2401');
    await expect(page.locator('.tab')).toHaveCount(1);
    const overflow = await page.locator('.row .tx').evaluateAll(rows => rows.filter(row => row.scrollWidth > row.clientWidth + 14).length);
    expect(overflow).toBe(0);
});

test('keeps a hostile message from running code or reaching a server', async ({ page }) => {
    const reached: string[] = [];
    let connections = 0;
    const server = createServer((request, response) => {
        reached.push(request.url ?? '');
        response.end();
    })
        .on('connection', () => connections++)
        .listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const html = `<html><head><meta http-equiv="refresh" content="0;url=${url}/refresh"><link rel="stylesheet" href="${url}/css"><link rel="preconnect" href="${url}">
<style>@import "${url}/import"; body { background: url(${url}/background) } @font-face { font-family: x; src: url(${url}/font) } * { font-family: x }</style></head>
<body onload="top.hacked = 1"><script>top.hacked = 1; fetch("${url}/fetch")</script><img src="${url}/image" onerror="top.hacked = 1"><img srcset="${url}/srcset"><iframe src="${url}/frame"></iframe>
<object data="${url}/object"></object><video poster="${url}/poster" src="${url}/video"></video><a id="link" href="${url}/link">Link</a><svg><image href="${url}/svg"/></svg><math><mtext><table><mglyph><style><p><link rel=preconnect href="${url}"><img src="${url}/mutated"></style></mglyph></table></mtext></math>
<template shadowrootmode="open"><link rel="preconnect" href="${url}"></template><img src="cid:constructor"><p id="end">End</p></body></html>`;
    const message = `${FIELDS}Subject: <img src=x onerror="hacked=1"><script>hacked=1</script>\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8; name="<img src=x onerror=hacked=1>"\r\n\r\n${html}\r\n`;
    await open(page, message, '<img src=x onerror=hacked=1>.eml');
    await decode(page, 'Message header');
    await expect(page.locator('.dec')).toContainText('<script>hacked=1</script>');
    await page.locator('#tree button', { hasText: 'text/html' }).click();
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('#end')).toHaveText('End');
    await frame.locator('#link').click();
    await expect(page.locator('.dec')).toContainText('1 image was not loaded');
    await expect(frame.locator('link, math, template, script, [onerror]')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => 'hacked' in window)).toBe(false);

    // the browser itself has to refuse connections, of the page and of the worker that sees the message
    const attempt = (target: string): Promise<string> =>
        fetch(target).then(
            () => 'connected',
            () => 'blocked'
        );
    expect(await page.evaluate(attempt, `${url}/page`)).toBe('blocked');
    const [worker] = page.workers();
    if (worker) {
        expect(await worker.evaluate(attempt, `${url}/worker`)).toBe('blocked');
    }
    expect(reached).toEqual([]);
    expect(connections).toBe(0);
    server.close();
});

test('works offline once it is loaded', async ({ page, context }) => {
    await context.setOffline(true);
    await openSample(page);
    await decode(page, 'text/html');
    await expect(page.frameLocator('iframe').locator('h1')).toBeVisible();
});

test('remembers the theme', async ({ page }) => {
    await page.click('#theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('shows one pane at a time', async ({ page }) => {
        await openSample(page);
        await expect(page.locator('#list')).toBeVisible();
        await expect(page.locator('#center')).toBeHidden();
        await page.locator('#list button', { hasText: 'The weekday is wrong' }).click();
        await page.getByRole('button', { name: 'Show in message' }).click();
        await expect(page.locator('.row.on').first()).toBeInViewport();
        await page.getByRole('button', { name: 'Show the rule' }).click();
        await expect(openProblem(page)).toBeInViewport();
        await page.locator('#tabs button', { hasText: 'Structure' }).click();
        await page.locator('#tree button', { hasText: 'application/pdf' }).click();
        await expect(page.locator('.row', { hasText: 'application/pdf' })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    });
});

for (const colorScheme of ['light', 'dark'] as const) {
    test(`is accessible in ${colorScheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme });
        const check = async (state: string): Promise<void> => {
            const { violations } = await new AxeBuilder({ page }).exclude('iframe').analyze();
            expect(
                violations.map(
                    ({ id, nodes }) => `${state}: ${id}: ${nodes.map(({ target, failureSummary }) => `${target.join(' ')} ${failureSummary ?? ''}`).join('; ')}`
                )
            ).toEqual([]);
        };
        await check('start');
        await page.click('#paste-open');
        await check('paste');
        await page.click('#paste-cancel');
        await openSample(page);
        await check('source');
        await page.click('#find-open');
        await check('find');
        await decode(page, 'Message header');
        await check('header');
        await decode(page, 'application/pdf');
        await check('part');
        await open(page, CLEAN);
        await check('clean');
    });
}
