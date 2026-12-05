import assert from 'node:assert/strict';
import test from 'node:test';
import { getLegacyCommunityArchiveUrl, isLegacyCommunityName } from '../../src/lib/legacy-community-links.ts';

const oldAddress = 'music-posting.eth';
const cid = 'QmdgqXYdYS9RmR4iteLi7HazsW954ZXd2uv4f77THUSztZ';

test('matches retired names without changing live community names or keys', () => {
  assert.equal(isLegacyCommunityName(oldAddress), true);
  assert.equal(isLegacyCommunityName('music-posting.ETH'), true);
  assert.equal(isLegacyCommunityName('music-posting.bso'), false);
  assert.equal(isLegacyCommunityName('12D3KooWPublicKey'), false);
  assert.equal(isLegacyCommunityName('music-posting.eth.example'), false);
  assert.equal(isLegacyCommunityName(undefined), false);
});

test('archive links use the exact CID and are scoped to retired community names', () => {
  assert.equal(getLegacyCommunityArchiveUrl(oldAddress, cid), `https://5archive.org/c/${cid}`);
  assert.equal(getLegacyCommunityArchiveUrl('music-posting.bso', cid), undefined);
  assert.equal(getLegacyCommunityArchiveUrl(oldAddress, undefined), undefined);
  assert.equal(getLegacyCommunityArchiveUrl(oldAddress, `${cid}/other`), undefined);
  assert.equal(getLegacyCommunityArchiveUrl(oldAddress, `${cid}#different-content`), undefined);
});

test('a cached record permits case variants of its .eth name only', () => {
  assert.equal(getLegacyCommunityArchiveUrl('MUSIC-posting.ETH', cid, oldAddress), `https://5archive.org/c/${cid}`);
  assert.equal(getLegacyCommunityArchiveUrl('other-community.eth', cid, oldAddress), undefined);
  assert.equal(getLegacyCommunityArchiveUrl(oldAddress, cid, 'music-posting.bso'), undefined);
});
