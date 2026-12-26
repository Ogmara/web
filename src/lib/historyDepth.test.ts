import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistoryDepth } from './historyDepth.ts';

/** A browser history with entries; `state` belongs to the entry. */
function fake(states: unknown[] = [null]) {
  let at = states.length - 1;
  return {
    get state(): any { return states[at]; },
    replaceState(s: unknown) { states[at] = s; },
    push() { states.splice(++at, states.length, null); },
    go(n: number) { at += n; },
  };
}

test('opened by a link: no step back', () => {
  assert.equal(createHistoryDepth(fake()).takeStepBack(), false);
});

test("the browser's own back button is counted", () => {
  const h = fake();
  const d = createHistoryDepth(h);
  h.push(); d.sync();
  h.go(-1); d.sync();
  assert.equal(d.takeStepBack(), false);
  h.go(1); d.sync();
  assert.equal(d.takeStepBack(), true, 'and forward again');
});

test('a second tap before the browser went back does not leave the app', () => {
  const h = fake();
  const d = createHistoryDepth(h);
  h.push(); d.sync();
  assert.equal(d.takeStepBack(), true);
  assert.equal(d.takeStepBack(), false);
  h.go(-1); d.sync();
  assert.equal(d.takeStepBack(), false);
});

test('a reload keeps the number, and syncing twice changes nothing', () => {
  const h = fake();
  const d = createHistoryDepth(h);
  h.push(); d.sync(); d.sync();
  h.push(); d.sync(); d.sync();
  const after = createHistoryDepth(h);
  assert.deepEqual([after.takeStepBack(), after.takeStepBack(), after.takeStepBack()], [true, true, false]);
});

test('other state of the entry stays, a foreign value is ignored', () => {
  const h = fake([{ a: 1, ogmaraDepth: 'x' }]);
  createHistoryDepth(h);
  assert.deepEqual(h.state, { a: 1, ogmaraDepth: 0 });
});

test('after a reset, only the steps since then lead back', () => {
  const h = fake();
  const d = createHistoryDepth(h);
  h.push(); d.sync();
  d.reset();
  assert.equal(d.takeStepBack(), false);
  h.push(); d.sync();
  assert.deepEqual([d.takeStepBack(), d.takeStepBack()], [true, false]);
  assert.equal(createHistoryDepth(h).takeStepBack(), true, 'kept after a reload');
});
