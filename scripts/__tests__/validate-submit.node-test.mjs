import assert from 'node:assert/strict';
import test from 'node:test';
import { getSubmitError } from '../../src/components/menu/submit/validate-submit.ts';

test('title-only post is valid, no link or body required', () => {
  assert.equal(getSubmitError({ title: 'hello', communityAddress: 'example.bso' }), undefined);
});

test('missing title is reported first', () => {
  assert.equal(getSubmitError({ title: '', communityAddress: 'example.bso' }), 'missing title');
  assert.equal(getSubmitError({}), 'missing title');
});

test('missing community is reported', () => {
  assert.equal(getSubmitError({ title: 'hello' }), 'missing community');
});

// Exercise the installed Yarn patch, including the code shared by posts and replies.
const { applyCommunityWordfilters } = await import(new URL('./lib/wordfilters.js', import.meta.resolve('@bitsocial/bitsocial-react-hooks')));
const challenges = [
  {
    publicOptions: {
      'wordfilter/v1/fieldNames': JSON.stringify(['vote.commentCid', 'commentModeration.commentCid', 'commentEdit.commentCid', 'comment.link', 'comment.content']),
      'wordfilter/v1/rules': JSON.stringify([{ src: 'first', dst: 'second' }]),
    },
  },
];

test('a community rule cannot redirect a vote or withdrawal', () => {
  for (const vote of [1, -1, 0]) {
    assert.throws(() => applyCommunityWordfilters('vote', { commentCid: 'first', vote }, challenges), /vote target/);
  }
});

test('reject redirected post and reply links while still filtering text', () => {
  for (const parentCid of [undefined, 'parent']) {
    const comment = { parentCid, link: 'https://first.example', content: 'first' };
    assert.throws(() => applyCommunityWordfilters('comment', comment, challenges), /link/);
    const safe = { ...comment, link: 'https://unchanged.example' };
    assert.deepEqual(applyCommunityWordfilters('comment', safe, challenges), { ...safe, content: 'second' });
  }
});

for (const type of ['commentModeration', 'commentEdit']) {
  test(`a community rule cannot redirect a ${type} action`, () => {
    assert.throws(() => applyCommunityWordfilters(type, { commentCid: 'first' }, challenges), /target/);
    const unchanged = { commentCid: 'untouched' };
    assert.deepEqual(applyCommunityWordfilters(type, unchanged, challenges), unchanged);
  });
}
