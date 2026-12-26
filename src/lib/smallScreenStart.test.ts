import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOwnChanges, startsOnPage } from './smallScreenStart.ts';

test('a link to a page opens the page, not the menu', () => {
  for (const h of ['#/news', '#/news/ab12', '#/news?tag=x', '#/chat/5', '#/chat/5/settings', '#/chat/5?m=ab', '#/dm/klv1x',
    '#/user/klv1x', '#/join/5?t=x', '#/settings', '#/settings/topics', '#/wallet/k5-callback', '#/channel/create']) {
    assert.equal(startsOnPage(h), true, h);
  }
});

test('lists, an empty and an unknown address open the menu', () => {
  for (const h of ['', '#', '#/', '#/chat', '#/chat/', '#/chat?x=1', '#/dm', '#/channel', '#/constructor', '#/nonsense']) {
    assert.equal(startsOnPage(h), false, h);
  }
});

test('an address change of the app is told from one that comes from outside', () => {
  const own = createOwnChanges();
  assert.equal(own.take('#/news/ab'), false, 'pasted link');
  own.add('#/news');
  own.add('#/dm');
  assert.equal(own.take('#/news'), true);
  assert.equal(own.take('#/dm'), true);
  assert.equal(own.take('#/dm'), false, 'counted once');
});
