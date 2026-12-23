/**
 * Holds the README to the number of tests there are. A number typed into prose
 * drifts, and nobody notices.
 *
 *   node tools/count.ts tests.tap         check it against a run that just happened
 *   node tools/count.ts tests.tap --fix   put the right number in
 */

import fs from 'node:fs';

const PLACES = [/!\[(\d+) tests\]/, /tests-(\d+)-brightgreen/, /# (\d+) tests, with real sockets/];

const passed = Number(/^# pass (\d+)$/m.exec(fs.readFileSync(process.argv[2]!, 'utf8'))?.[1]);
if (!passed) throw new Error('No tests passed, or this is not the output of node --test.');

let readme = fs.readFileSync('README.md', 'utf8');
for (const place of PLACES) {
  const found = place.exec(readme);
  if (!found) throw new Error(`The README no longer says how many tests there are where ${place} was.`);
  if (Number(found[1]) === passed) continue;
  if (process.argv[3] !== '--fix') throw new Error(`The README says ${found[1]} tests, and ${passed} passed.`);
  readme = readme.replace(place, (whole, n) => whole.replace(n, String(passed)));
}
fs.writeFileSync('README.md', readme);
console.log(`${passed} tests, and the README says so.`);
