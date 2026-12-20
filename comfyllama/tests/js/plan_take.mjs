import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planTake } from '../../web/js/mediaDirector.js';

// The same plan as director.py for every half second up to two minutes,
// at five different maximum segment lengths.
// The table comes from director.py itself, built by test_director.py.
const table = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const [duration, most, count, window, total] of table) {
  assert.deepEqual(planTake(duration, most), { count, window, total }, `${duration} s at most ${most} s`);
}
console.log('ok', table.length);
