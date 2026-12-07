import assert from 'node:assert/strict';
import test from 'node:test';
import { getCommunityEditable } from '../../src/lib/community-editable.ts';

const settings = { challenges: [{ name: 'question' }] };

test('uses the editable props pkc-js built', () => {
  const editable = { title: 'from pkc-js' };
  assert.equal(getCommunityEditable({ editable, settings, title: 'stale' }), editable);
});

test('rebuilds editable for an owned community restored from the cache after a reload', () => {
  // the shape bitsocial-react-hooks caches for an owned community, without the editable pkc-js left off
  const cachedCommunity = {
    raw: { localCommunity: {} },
    clients: {},
    started: false,
    address: 'music.bso',
    shortAddress: 'music.bso',
    name: 'music.bso',
    title: 'music',
    description: undefined,
    pubsubTopic: '12D3KooWPublicKey',
    signer: { privateKey: 'secret' },
    settings,
    challenges: [{ type: 'text/plain' }],
  };
  // same props and order as pkc-js community.editable, nothing that isn't an edit option
  assert.equal(
    JSON.stringify(getCommunityEditable(cachedCommunity)),
    JSON.stringify({ name: 'music.bso', title: 'music', pubsubTopic: '12D3KooWPublicKey', address: 'music.bso', settings }),
  );
});

test('leaves a remote community without editable props', () => {
  assert.equal(getCommunityEditable({ address: 'music.bso', title: 'music', challenges: [] }), undefined);
  assert.equal(getCommunityEditable(undefined), undefined);
});
