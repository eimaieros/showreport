/** The finished program and the page it serves, in a real browser, with real packets. */

import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { preview } from 'vite';
import about from '../package.json' with { type: 'json' };
import { buildSacn } from '../src/protocol/sacn.ts';

const PROGRAM = path.join(import.meta.dirname, '../dist/showreport.mjs');
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'showreport-'));
let program: ChildProcess;

async function start(port: number): Promise<string> {
  program = spawn(process.execPath, [PROGRAM, '--folder', folder, '--port', String(port), '--no-poll'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((found, failed) => {
    let text = '';
    program.stdout!.on('data', (chunk) => {
      text += chunk;
      const url = /http:\/\/localhost:\d+/.exec(text)?.[0];
      if (url) found(url);
    });
    program.once('exit', (code) => failed(new Error(`the program stopped with ${code}`)));
  });
}

async function stop(signal: NodeJS.Signals): Promise<void> {
  const gone = new Promise((done) => program.once('exit', done));
  program.kill(signal);
  await gone;
}

/** A desk with one light on, which can be pulled out and put back. */
const desk = { socket: dgram.createSocket('udp4'), level: 200, plugged: false, sequence: 0 };
const frames = setInterval(() => {
  desk.sequence = (desk.sequence + 1) & 0xff;
  if (!desk.plugged) return;
  const levels = new Uint8Array(512).fill(0);
  levels[0] = desk.level;
  // Something always moves, or a quiet desk would be a slow one.
  levels[99] = desk.sequence;
  const packet = buildSacn({ cid: 'cd'.repeat(16), name: 'Real desk', universe: 5, sequence: desk.sequence, levels });
  desk.socket.send(packet, 5568, '127.0.0.1');
}, 25);

const done = (what: string) => console.log(`ok  ${what}`);
const has = (page: Page, text: string | RegExp) => page.getByText(text).first().waitFor({ timeout: 8000 });

/** Nothing on a phone may stick out sideways, and nothing may go wrong quietly. */
async function healthy(page: Page, errors: string[]): Promise<void> {
  const [wide, room] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(wide! <= room!, `the page is ${wide} wide in a window of ${room}`);
  assert.deepEqual(errors, []);
}

function listen(page: Page, expected = /^$/): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !expected.test(m.text()) && errors.push(m.text()));
  return errors;
}

assert.equal(execFileSync(process.execPath, [PROGRAM, '--version'], { encoding: 'utf8' }), `showreport ${about.version}\n`);
done('the finished file knows which version it is');

const browser = await chromium.launch();
try {
  let url = await start(0);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // While the program is dead the browser complains, and it should.
  const errors = listen(page, /WebSocket|ERR_CONNECTION/);
  await page.goto(url);
  await has(page, 'Nothing has arrived yet');
  done('before the first packet it says where to look');

  desk.plugged = true;
  await has(page, 'No problems');
  await has(page, 'Real desk');
  // Somebody who tries a cable for a few seconds is not news. This one stays.
  await sleep(6000);
  desk.plugged = false;
  await sleep(4000);
  desk.plugged = true;
  await has(page, '1 problem');
  await has(page, /Real desk \(127\.0\.0\.1\) stopped sending sACN universe 5 for [34]\.\d.s/);
  done('a cable pulled for four seconds is in the report');

  await page.locator('.line a').first().click();
  await has(page, 'is not sending');
  assert.match(page.url(), /#on=sacn:5&at=\d+/);
  const channel = page.getByLabel('Channel');
  await channel.fill('1');
  await has(page, /Real desk silent/);
  await page.getByLabel('Go to a time').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await has(page, /Real desk 200/);
  done('and the light that was on before it can be found with the arrow keys');

  await page.getByRole('button', { name: 'Now' }).click();
  await has(page, /Real desk 200/);
  desk.level = 50;
  await has(page, /Real desk 50/);
  done('what is sent now shows now');

  // Where somebody is looking ends up in the address, to send to somebody else.
  await page.waitForURL(/#on=sacn:5(&channel=1)?$/);
  const link = await page.evaluate(() => location.hash);
  await stop('SIGKILL');
  await has(page, /Lost contact with the recorder/);
  await sleep(6000);
  url = await start(Number(new URL(url).port));
  await has(page, /The recorder was off for \d/);
  await has(page, '1 problem');
  assert.equal(await page.getByText(/Lost contact/).count(), 0);
  done('killed and started again, it goes on with the same evening, and so does the page');
  await healthy(page, errors);
  await page.close();

  const phone = await browser.newContext({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  const small = await phone.newPage();
  const smallErrors = listen(small);
  await small.goto(url);
  await small.locator('.line a').first().tap();
  await has(small, 'is not sending');
  await healthy(small, smallErrors);
  await small.goBack();
  await has(small, '1 problem');
  assert.ok(await small.locator('.sheet').isVisible());
  await small.goto(`${url}/${link}`);
  await small.getByRole('heading', { name: 'Now' }).waitFor();
  await healthy(small, smallErrors);
  done('on a phone the report and the levels take turns, and back is back');

  await stop('SIGTERM');
  assert.ok(fs.readdirSync(folder).every((f) => f.endsWith('.srec.gz')));

  const site = await preview({ configFile: 'vite.config.ts', mode: 'demo', preview: { port: 0 } });
  const demo = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const demoErrors = listen(demo);
  await demo.goto(site.resolvedUrls!.local[0]!);
  await has(demo, '4 problems');
  for (const text of [/stopped sending sACN universes 1 to 6/, /both sent sACN universe 3/, /never arrived/, /stopped answering/]) {
    await has(demo, text);
  }
  await healthy(demo, demoErrors);
  await site.close();
  done('the page on the web plays its evening and finds the four things that go wrong');
} finally {
  clearInterval(frames);
  desk.socket.close();
  await browser.close();
  if (program!.exitCode === null) program!.kill('SIGKILL');
  fs.rmSync(folder, { recursive: true, force: true });
}
