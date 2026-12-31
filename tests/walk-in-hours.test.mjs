import test from 'node:test';
import assert from 'node:assert/strict';
import { walkInDurations } from '../src/services/walkInHours.ts';

const slots = Array.from({length: 16}, (_, i) => ({
  time: String(i + 8).padStart(2, '0') + ':00', status: 'Open', price: i < 8 ? 200 : 300,
}));
test('whole day, mixed pricing and midnight', () => {
  assert.equal(walkInDurations(slots, '08:00').length, 16);
  assert.deepEqual(walkInDurations(slots, '19:00').at(-1), {hours: 5, end: '24:00', total: 1500});
  assert.equal(walkInDurations(slots, '15:00')[1].total, 500);
});
for (const status of ['Booked','Held','Closed','Past']) {
  test('cannot cross or start on ' + status, () => {
    const day = slots.map(s => s.time === '17:00' ? {...s, status} : s);
    assert.equal(walkInDurations(day, '12:00').at(-1).end, '17:00');
    assert.deepEqual(walkInDurations(day, '17:00'), []);
    assert.equal(walkInDurations(day, '18:00').length, 6);
  });
}
test('missing hours or rates interrupt a range', () => {
  assert.equal(walkInDurations(slots.filter(s=>s.time!=='21:00'), '19:00').length,2);
  assert.equal(walkInDurations(slots.map(s=>({...s,price:null})), '19:00').length,0);
});
