// Node strips the types from src/lib/tipping.ts on import, which is why that file has no relative imports.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { getAddress, keccak256, parseTransaction, recoverMessageAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getKeyAddressFromPkcPrivateKey, matchesLegacyEthAddress } from '@bitsocial/bitsocial-react-hooks/author-wallet-proof';
import {
  buildTipClaim,
  formatTokenAmount,
  getInAppWallet,
  isPendingTipSender,
  getKeyAddressFromPublicKey,
  getMiningStatus,
  getOwedFees,
  getDiscardBlock,
  getInvalidWalletKey,
  getTipOfferBlock,
  getTipRecipient,
  getTipRecipientWallets,
  getTipTransactionKeys,
  isBurnAddress,
  minConfirmationsOptionName,
  sharesTransaction,
  getSharedTransactionClaims,
  zeroAddress,
  getTip,
  getTipAmountError,
  getTipClaimPublishOptions,
  getTippingConfig,
  setCommentValidator,
  getSignedRecordMismatch,
  getTipSendPlan,
  getTipSettleOutcome,
  getTokenKey,
  getProvenWalletAddresses,
  getTipReplies,
  getTipCheck,
  getTipCheckError,
  getVerifiedTip,
  getVerifiedTipTotals,
  getParentBindingSuffix,
  getWalletMessageToSign,
  hasParentBinding,
  verifyWalletProof,
  getWalletProofError,
  normalizeWalletSignature,
  parseTokenAmount,
  sumTips,
  tokensOptionName,
  checkTip,
  verifyTip,
  walletTimestampAllowanceSeconds,
  getFlowAfterSettle,
  getFlowAfterStorageChange,
  getDecimalsInputIssue,
  isSameTip,
  shouldPublishClaim,
  writePendingTip,
} from '../../src/lib/tipping.ts';
import {
  checkTipOnChain,
  ensureBroadcast,
  ensureRpcChainId,
  getTokenInfo,
  getNonceAfter,
  getSignedNonce,
  getPendingTipSenderAddress,
  getTipsSharingNonces,
  isTransferDead,
  batchImplementation,
  sendsOneAtATime,
  signBatch,
  signTransfer,
  simulateTransfer,
  waitForTransaction,
} from '../../src/lib/tipping-chain.ts';
import {
  finalityConfirmations,
  getResultToStore,
  getTipErrorReport,
  getTipResultKey,
  getTipRetryDelay,
  isRetryableTipFailure,
  rankTipVerification,
  readStoredTipResults,
  verifiedTipsStorageKey,
  verifyCheckedTip,
  writeStoredTipResult,
} from '../../src/lib/tipping-verification.ts';

const usdc = getAddress('0xa0b86991c6218b36c1d19d4a5e9eb0ce3606eb48');
const dai = getAddress('0x6b175474e89094c44da98b954eedeac495271d0f');
const nft = '0x2222222222222222222222222222222222222222';
const feeRecipient = '0x1111111111111111111111111111111111111111';
const txHash = `0x${'a'.repeat(64)}`;
const feeTxHash = `0x${'b'.repeat(64)}`;

// the token list as BSIP-24 has it: the fees of an entry are keyed by their recipient, and there are up to two
const exampleTokens = [
  { chainId: 1, type: 'native', minAmount: '1000000000000000', fees: { [feeRecipient]: { percent: '2' } } },
  // the default setup of the reference challenge for an ERC-20: one fee to an address, one burned
  { chainId: 1, type: 'erc20', address: usdc, minAmount: '1000000', fees: { [feeRecipient]: { percent: '2.5' }, [zeroAddress]: { percent: '2.5' } } },
  { chainId: 1, type: 'erc20', address: dai, fees: { [feeRecipient]: { amount: '500000000000000000' } } },
  { chainId: 1, type: 'erc721', address: nft, fees: { [feeRecipient]: { amount: '1000000', token: usdc } } },
  { chainId: 1, type: 'erc721', address: '0x3333333333333333333333333333333333333333' },
];

// a tip record names the contract it was accepted under
const v1 = (tip) => ({ contract: 'tipping/v1', ...tip });
// what getTip reads from a record with an amount and no fees
const readTip = ({ contract: _contract, ...tip }) => ({ ...tip, fees: [], amount: BigInt(tip.amount) });

const communityWith = (publicOptions) => ({ challenges: [{ type: 'text/plain' }, { type: 'text/plain', publicOptions }] });
const exampleCommunity = communityWith({ [tokensOptionName]: JSON.stringify(exampleTokens) });

test('the wallet message is the exact agreed string', () => {
  assert.equal(
    getWalletMessageToSign('12D3KooWScGWHZLpStnX74jENavUzXK4EBVCSRSnHes1JJBdLX5J', '0x5050A4F4b3f9338C3472dcC01A87C76A144b3c9c', 1770000000),
    '{"domainSeparator":"bitsocial-author-wallet","authorPublicKey":"12D3KooWScGWHZLpStnX74jENavUzXK4EBVCSRSnHes1JJBdLX5J","walletAddress":"0x5050a4f4b3f9338c3472dcc01a87c76a144b3c9c","timestamp":1770000000}',
  );
});

test('the key address of a public key matches the one pkc-js derives', () => {
  // a signer created by pkc-js 0.0.148: signer.publicKey and signer.address
  assert.equal(getKeyAddressFromPublicKey('+X1OBktHFm0E1cwKLWu81Va0cAlVhj/i4snOqMz9X2k'), '12D3KooWScGWHZLpStnX74jENavUzXK4EBVCSRSnHes1JJBdLX5J');
  assert.equal(getKeyAddressFromPublicKey('AAAA'), undefined);
  assert.equal(getKeyAddressFromPublicKey('not base64 !'), undefined);
});

// Seed 1 is also a known secp256k1 key. Its legacy and HKDF addresses must stay distinct even after caching.
const signer = { privateKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE=', publicKey: 'TLWr9q15+/WrvMr8wmnYXNJlHtS4hbWGnyQa7fCluik=' };
const migrated = { signer, ethWalletDerivation: 'legacy', signerSeedExposed: true };
const rotated = { ...migrated, ethWalletDerivation: 'hkdf-v1' };

test('the in-app wallet preserves the migrated address and changes on rotation with the same signer', () => {
  const legacy = getInAppWallet(migrated);
  const current = getInAppWallet(rotated);
  assert.equal(legacy.address, '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');
  assert.equal(current.address, '0xdBfdca8C361C5C77B654feb98faa3F52Ec6732Ac');
  assert.equal(getInAppWallet({ signer }).address, current.address);
  assert.equal(getInAppWallet({ ...migrated, signerSeedExposed: false }).address, current.address);
  assert.equal(getInAppWallet(migrated).address, legacy.address);
  assert.equal(getInAppWallet({ signer: { privateKey: btoa('short') } }), undefined);
  assert.equal(getInAppWallet({ ...migrated, signer: { privateKey: btoa(String.fromCharCode(...Array(32).fill(0))) } }), undefined);
});

test('new transfers may be signed only by the original tip sender, including older tips with no stored sender', () => {
  const legacy = getInAppWallet(migrated);
  const current = getInAppWallet(rotated);
  assert.equal(isPendingTipSender(legacy), true);
  assert.equal(isPendingTipSender(current), false);
  assert.equal(isPendingTipSender(current, current.address), true);
  assert.equal(isPendingTipSender(current, current.address.toLowerCase()), true);
  assert.equal(isPendingTipSender(current, legacy.address), false);
  assert.equal(isPendingTipSender(legacy, current.address), false);
});

test('a fully signed tip can resume after rotation without the new wallet signing or supplying its address', async () => {
  const legacy = getInAppWallet(migrated);
  const current = getInAppWallet(rotated);
  const txRaw = await privateKeyToAccount(legacy.privateKey).signTransaction({
    type: 'eip1559',
    chainId: 1,
    nonce: 0,
    to: current.address,
    gas: 21000n,
    maxFeePerGas: 3n,
    maxPriorityFeePerGas: 1n,
  });
  const saved = { chainId: 1, txRaw, txHash: keccak256(txRaw) };
  for (const tip of [saved, { ...saved, senderAddress: legacy.address }]) {
    assert.equal(isPendingTipSender(current, tip.senderAddress), false);
    assert.deepEqual(getTipSendPlan(tip), { sendFees: [], sendTip: false });
    assert.equal(await getPendingTipSenderAddress(tip), legacy.address.toLowerCase());
  }
  assert.equal(await getPendingTipSenderAddress({ chainId: 1, txHash: saved.txHash }), undefined);
});

test('nonce selection and discard dependencies follow the sender across rotation, even for old fee-only records', async () => {
  const legacy = getInAppWallet(migrated);
  const current = getInAppWallet(rotated);
  const txRaw = await privateKeyToAccount(legacy.privateKey).signTransaction({
    type: 'eip1559',
    chainId: 1,
    nonce: 4,
    to: current.address,
    gas: 21000n,
    maxFeePerGas: 3n,
    maxPriorityFeePerGas: 1n,
  });
  const old = { accountId: 'a', chainId: 1, txRaw };
  const feeOnly = { accountId: 'a', chainId: 1, fees: [{ raw: txRaw }] };
  const fresh = { accountId: 'a', chainId: 1, senderAddress: current.address };
  const stillLegacy = { accountId: 'a', chainId: 1, senderAddress: legacy.address.toLowerCase() };
  const sameChain = [old, feeOnly, fresh, stillLegacy];
  const saved = [...sameChain, { ...old, chainId: 10 }, { ...fresh, chainId: 10 }, { accountId: 'a', chainId: 1 }, { ...old, txRaw: '0xdead' }];
  assert.deepEqual(await getTipsSharingNonces(fresh, saved), [fresh]);
  assert.deepEqual(await getTipsSharingNonces(stillLegacy, saved), [old, feeOnly, stillLegacy]);
  assert.deepEqual(await getTipsSharingNonces(old, saved), [old, feeOnly, stillLegacy]);
  assert.deepEqual(await getTipsSharingNonces(feeOnly, saved), [old, feeOnly, stillLegacy]);

  const nextNonce = async (tip) => Math.max(0, ...(await getTipsSharingNonces(tip, [old])).map((other) => getNonceAfter(other.txRaw)));
  assert.equal(await nextNonce(fresh), 0);
  assert.equal(await nextNonce(stillLegacy), 5);
  const discard = async (tip) =>
    getDiscardBlock(
      [0],
      (await getTipsSharingNonces(tip, [old])).map((other) => [getSignedNonce(other.txRaw)]),
      false,
    );
  assert.equal(await discard(fresh), undefined);
  assert.match(await discard(stillLegacy), /signed after this one/);
});

test('the old evm proof verifies for this signer but cannot undo rotation when an external eth wallet is linked', async () => {
  const legacy = getInAppWallet(migrated);
  const current = getInAppWallet(rotated);
  const eth = await createWallet(signer.publicKey);
  const evm = await createWalletOf(privateKeyToAccount(legacy.privateKey), signer.publicKey);
  const keyAddress = getKeyAddressFromPkcPrivateKey(signer.privateKey);
  assert.equal(matchesLegacyEthAddress(signer.privateKey, evm.address), true);
  assert.equal(verifyWalletProof(evm, keyAddress).outcome, 'valid');
  const author = { wallets: { eth, evm } };
  assert.equal(getInAppWallet({ ...migrated, author }).address, legacy.address);
  assert.equal(getInAppWallet({ ...rotated, author }).address, current.address);
  assert.equal(getInAppWallet({ signer, author }).address, current.address);
});

const secp256k1Order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

// the high s form of a signature: s replaced by n - s and v flipped. It recovers the same address.
const toHighS = (signature) => {
  const s = secp256k1Order - BigInt(`0x${signature.substring(66, 130)}`);
  const v = signature.substring(130) === '1b' ? '1c' : '1b';
  return `${signature.substring(0, 66)}${s.toString(16).padStart(64, '0')}${v}`;
};
// the same signature with v written as 0 or 1
const toV01 = (signature) => `${signature.substring(0, 130)}${signature.substring(130) === '1b' ? '00' : '01'}`;

// the test vectors of BSIP-22, copied unchanged from the BSIPs repository
const vectors = JSON.parse(readFileSync(new URL('./fixtures/bsip-22-wallet-proof-vectors.json', import.meta.url), 'utf8'));
const vector = {
  publicKey: vectors.authorKey.publicKeyBase64Unpadded,
  keyAddress: vectors.authorKey.address,
  walletPrivateKey: `0x${vectors.walletPrivateKeyHex}`,
  message: vectors.proofMessage,
  entry: vectors.cases[0].entry,
};
const withSignature = (signature) => ({ ...vector.entry, signature: { ...vector.entry.signature, signature } });

test('the BSIP test vector is a valid proof, and this client produces the same one', async () => {
  assert.equal(getKeyAddressFromPublicKey(vector.publicKey), vector.keyAddress);
  assert.equal(getWalletMessageToSign(vector.keyAddress, vector.entry.address, vector.entry.timestamp), vector.message);
  assert.equal(await getWalletProofError(vector.entry, vector.keyAddress, 1790000000), undefined);
  // the address is compared without regard to letter case
  assert.equal(await getWalletProofError({ ...vector.entry, address: vector.entry.address.toLowerCase() }, vector.keyAddress, 1790000000), undefined);

  const account = privateKeyToAccount(vector.walletPrivateKey);
  assert.equal(account.address, vector.entry.address);
  assert.equal(normalizeWalletSignature(await account.signMessage({ message: vector.message })), vector.entry.signature.signature);
});

test('a proof may be dated at most 300 seconds ahead of the verifier', async () => {
  assert.equal(walletTimestampAllowanceSeconds, 300);
  // valid from the proof's timestamp less the allowance
  assert.equal(await getWalletProofError(vector.entry, vector.keyAddress, 1789999700), undefined);
  assert.equal(await getWalletProofError(vector.entry, vector.keyAddress, 1789999699), 'timestamp is more than 300 seconds in the future');
  assert.equal(await getWalletProofError({ ...vector.entry, timestamp: 1790000301 }, vector.keyAddress, 1790000000), 'timestamp is more than 300 seconds in the future');
  for (const timestamp of [1790000000.5, '1790000000', undefined]) {
    assert.equal(await getWalletProofError({ ...vector.entry, timestamp }, vector.keyAddress, 1790000000), 'timestamp is not an integer');
  }
  assert.equal(await getWalletProofError({ ...vector.entry, timestamp: -1 }, vector.keyAddress, 1790000000), 'timestamp is negative');
});

test('a proof has one accepted signature encoding: v of 27 or 28 and a low s', async () => {
  const now = 1790000000;
  const { signature } = vector.entry.signature;
  // v written as 1 in place of 28
  const v01 = toV01(signature);
  assert.equal(v01.substring(130), '01');
  assert.equal(await getWalletProofError(withSignature(v01), vector.keyAddress, now), 'signature v is not 27 or 28');
  assert.equal(await getWalletProofError(withSignature(`${signature.substring(0, 130)}00`), vector.keyAddress, now), 'signature v is not 27 or 28');

  // the high s twin recovers the same address, which is why it has to be rejected by rule
  const highS = toHighS(signature);
  assert.equal(highS.substring(130), '1b');
  assert.equal((await recoverMessageAddress({ message: vector.message, signature: highS })).toLowerCase(), vector.entry.address.toLowerCase());
  assert.equal(await getWalletProofError(withSignature(highS), vector.keyAddress, now), 'signature s is in the upper half of the curve order');

  for (const malformed of ['0x1234', signature.substring(0, 130), `${signature}00`, signature.substring(2), `0x${'zz'.repeat(65)}`]) {
    assert.equal(await getWalletProofError(withSignature(malformed), vector.keyAddress, now), 'signature is not 65 bytes as 0x and 130 hex digits');
  }
  assert.equal(await getWalletProofError(withSignature(undefined), vector.keyAddress, now), 'signature.signature is not a string');
});

test('a signature is normalised to the accepted encoding before it is stored', async () => {
  const { signature } = vector.entry.signature;
  assert.equal(normalizeWalletSignature(signature), signature);
  assert.equal(normalizeWalletSignature(toV01(signature)), signature);
  assert.equal(normalizeWalletSignature(toHighS(signature)), signature);
  assert.equal(normalizeWalletSignature(toV01(toHighS(signature))), signature);
  // upper case hex in, the same bytes out
  assert.equal(normalizeWalletSignature(`0x${signature.substring(2).toUpperCase()}`).toLowerCase(), signature);
  for (const invalid of ['0x1234', `${signature.substring(0, 130)}02`, `${signature.substring(0, 130)}1d`, 'nope']) {
    assert.equal(normalizeWalletSignature(invalid), undefined);
  }
  // every proof this client signs verifies
  for (let index = 0; index < 8; index++) {
    const account = privateKeyToAccount(generatePrivateKey());
    const normalized = normalizeWalletSignature(await account.signMessage({ message: getWalletMessageToSign(vector.keyAddress, account.address, 1790000000) }));
    assert.equal(await getWalletProofError({ ...withSignature(normalized), address: account.address }, vector.keyAddress, 1790000000), undefined);
  }
});

// Signatures of a proof over the messages the first clients signed, made once with the vector's wallet
// key and kept as they are, so the old message text is not stored here: one per author field they used.
const legacySignatures = [
  '0x542104ce0ea9f7719c744716edc5734c9ba280e31a3b6d405ef4c753bcfee93405f919e1e157754e17fa36ad3f11910c72640bea3d93b96eb347254acb11ff421c',
  '0xf1c560bf37cacbfa776ed6762ad6ebd3738a1d2c7dd8bec175c3ec80141b5745783156bc937322dd7033161d0b4912e70e829428995c7ce4b8e5e90103354df71c',
];
test('a proof signed over the messages of the first clients is not valid', async () => {
  const now = 1790000000;
  for (const signature of legacySignatures) {
    assert.equal(await getWalletProofError(withSignature(signature), vector.keyAddress, now), 'signature does not recover the wallet address');
  }
});

test('a wallet proof is valid only for the author key it names', async () => {
  const now = 1790000000;
  // copied into a publication signed by another key
  assert.equal(await getWalletProofError(vector.entry, '12D3KooWScGWHZLpStnX74jENavUzXK4EBVCSRSnHes1JJBdLX5J', now), 'signature does not recover the wallet address');
  // the strings older clients signed, and the field name they used
  const account = privateKeyToAccount(vector.walletPrivateKey);
  for (const message of [
    `{"domainSeparator":"pkc-author-wallet","authorAddress":"${vector.keyAddress}","timestamp":1790000000}`,
    `{"domainSeparator":"legacy-author-wallet","authorAddress":"${vector.keyAddress}","timestamp":1790000000}`,
    `{"domainSeparator":"bitsocial-author-wallet","authorAddress":"${vector.keyAddress}","timestamp":1790000000}`,
  ]) {
    const old = withSignature(normalizeWalletSignature(await account.signMessage({ message })));
    assert.equal(await getWalletProofError(old, vector.keyAddress, now), 'signature does not recover the wallet address');
  }
  for (const address of ['example.eth', vector.entry.address.substring(2), `${vector.entry.address}00`]) {
    assert.equal(await getWalletProofError({ ...vector.entry, address }, vector.keyAddress, now), 'address is not a 0x address with 40 hex digits');
  }
  assert.equal(await getWalletProofError({ ...vector.entry, address: undefined }, vector.keyAddress, now), 'address is not a string');
  // another signature type is unproven, not wrong
  for (const type of ['sol', 'eip712']) {
    const entry = { ...vector.entry, signature: { ...vector.entry.signature, type } };
    assert.deepEqual(await verifyWalletProof(entry, vector.keyAddress, now), { outcome: 'unknown', reason: 'the wallet signature type is not eip191' });
  }
  assert.equal((await verifyWalletProof({ ...vector.entry, signature: { ...vector.entry.signature, type: undefined } }, vector.keyAddress, now)).outcome, 'invalid');
  assert.equal(await getWalletProofError(undefined, vector.keyAddress, now), 'wallet is not an object');
  assert.equal(await getWalletProofError(vector.entry, undefined, now), 'the author has no public key');
});

test('reads the tipping/v1 options of the first challenge that publishes the token list', () => {
  const config = getTippingConfig(exampleCommunity);
  // the position in community.challenges, past the challenge that has no options
  assert.equal(config.challengeIndex, 1);
  assert.equal(config.tokens.length, 5);
  assert.deepEqual(config.tokens[0], { chainId: 1, type: 'native', address: undefined, minAmount: 1000000000000000n, fees: [{ recipient: feeRecipient, percent: '2' }] });
  // up to two fees, each keyed by its recipient
  assert.deepEqual(config.tokens[1].fees, [
    { recipient: feeRecipient, percent: '2.5' },
    { recipient: zeroAddress, percent: '2.5' },
  ]);
  assert.deepEqual(config.tokens[2].fees, [{ recipient: feeRecipient, amount: 500000000000000000n }]);
  assert.deepEqual(config.tokens[3].fees, [{ recipient: feeRecipient, amount: 1000000n, token: usdc.toLowerCase() }]);
  assert.deepEqual(config.tokens[4].fees, []);
  assert.deepEqual(config.minConfirmations, {});
  // a fee recipient written with its checksum is read in lowercase
  const checksummed = getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify([{ chainId: 1, type: 'native', fees: { [usdc]: { percent: '1' } } }]) }));
  assert.equal(checksummed.tokens[0].fees[0].recipient, usdc.toLowerCase());

  // the tipping challenge is the first one with the key, whatever its value: a later one is never read in its place
  const valid = { [tokensOptionName]: JSON.stringify(exampleTokens) };
  assert.equal(getTippingConfig({ challenges: [{ publicOptions: { [tokensOptionName]: 'not json' } }, { publicOptions: valid }] }), undefined);
  // a tipping challenge with exclude items would take an excused author's payment and record nothing
  assert.equal(getTippingConfig({ challenges: [{ publicOptions: valid, exclude: [{ role: ['owner'] }] }] }), undefined);
  assert.equal(getTippingConfig({ challenges: [{ publicOptions: valid, exclude: [] }] }).tokens.length, 5);
});

test('the confirmations a community asks for are read per chain id, and an option that is not valid means no tipping', () => {
  const tokens = JSON.stringify([
    { chainId: 1, type: 'native' },
    { chainId: 137, type: 'native' },
  ]);
  const withConfirmations = (minConfirmations) => getTippingConfig(communityWith({ [tokensOptionName]: tokens, [minConfirmationsOptionName]: minConfirmations }));
  assert.deepEqual(withConfirmations('{"1":2,"137":64}').minConfirmations, { 1: 2, 137: 64 });
  // a chain id that is not named needs 1, which is what an absent entry means
  assert.deepEqual(withConfirmations('{"137":64}').minConfirmations, { 137: 64 });
  for (const invalid of ['not json', '[]', '2', '{"01":2}', '{"5":2}', '{"1":0}', '{"1":1.5}', '{"1":"2"}', '{"1":null}', '{" 1":2}', 2]) {
    assert.equal(withConfirmations(invalid), undefined, String(invalid));
  }
});

test('a community without readable tipping options has no tipping, and nothing throws', () => {
  for (const community of [
    undefined,
    {},
    { challenges: 'nope' },
    { challenges: [null, { publicOptions: null }, { publicOptions: { other: 'x' } }] },
    communityWith({ [tokensOptionName]: 'not json' }),
    communityWith({ [tokensOptionName]: '{"chainId":1}' }),
    communityWith({ [tokensOptionName]: '[]' }),
    communityWith({ [tokensOptionName]: 42 }),
  ]) {
    assert.equal(getTippingConfig(community), undefined);
  }
});

test('one entry that cannot be read makes the whole token list invalid', () => {
  const badChecksum = `0xB${usdc.substring(3).toLowerCase()}`;
  const invalid = [
    null,
    { type: 'erc20', address: usdc },
    // a chain is named by a positive integer JSON number and nothing else
    { chainTicker: 'eth', type: 'erc20', address: usdc },
    { chainId: 1, chainTicker: 'eth', type: 'erc20', address: usdc },
    { chainId: '1', type: 'erc20', address: usdc },
    { chainId: 0, type: 'erc20', address: usdc },
    { chainId: -1, type: 'erc20', address: usdc },
    { chainId: 1.5, type: 'erc20', address: usdc },
    { chainId: 2 ** 53, type: 'erc20', address: usdc },
    { chainId: null, type: 'erc20', address: usdc },
    { chainId: 1, type: 'erc1155', address: usdc },
    { chainId: 1, type: 'erc20' },
    { chainId: 1, type: 'erc20', address: 'usdc.eth' },
    { chainId: 1, type: 'erc20', address: badChecksum },
    { chainId: 1, type: 'native', address: usdc },
    { chainId: 1, type: 'erc20', address: usdc, minAmount: '1.5' },
    { chainId: 1, type: 'erc20', address: usdc, minAmount: 5 },
    { chainId: 1, type: 'erc721', address: nft, minAmount: '1' },
    // the single fee of the shape before BSIP-24, and any other member the contract does not list
    { chainId: 1, type: 'erc20', address: usdc, fee: { percent: '2' } },
    { chainId: 1, type: 'erc20', address: usdc, name: 'USDC' },
    // fees: one or two members, keyed by an address, each exactly one kind of fee
    { chainId: 1, type: 'erc20', address: usdc, fees: {} },
    { chainId: 1, type: 'erc20', address: usdc, fees: [] },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: {} } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { percent: '2', amount: '1' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { percent: '-2' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { percent: 2 } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { percent: '2', to: feeRecipient } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { amount: '0' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { amount: '1', token: dai } } },
    { chainId: 1, type: 'native', fees: { [feeRecipient]: { amount: '1', token: dai } } },
    { chainId: 1, type: 'erc721', address: nft, fees: { [feeRecipient]: { percent: '2' } } },
    { chainId: 1, type: 'erc721', address: nft, fees: { [feeRecipient]: { amount: '1', token: 'usdc.eth' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { 'community.eth': { percent: '2' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [badChecksum]: { percent: '2' } } },
    { chainId: 1, type: 'erc20', address: usdc, fees: { [feeRecipient]: { percent: '1' }, [zeroAddress]: { percent: '1' }, [nft]: { percent: '1' } } },
    // one recipient under two keys, in two letter cases
    { chainId: 1, type: 'erc20', address: usdc, fees: { [dai]: { percent: '1' }, [dai.toLowerCase()]: { percent: '1' } } },
  ];
  const valid = [exampleTokens[1], { ...exampleTokens[1], chainId: 11155111 }];
  const read = (tokens) => getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify(tokens) }));
  for (const entry of invalid) {
    assert.equal(read([...valid, entry]), undefined, JSON.stringify(entry));
  }
  const config = read(valid);
  assert.deepEqual(
    config.tokens.map(({ chainId, address }) => [chainId, address]),
    [
      [1, usdc.toLowerCase()],
      [11155111, usdc.toLowerCase()],
    ],
  );
  // the same token on two chains is two tokens
  assert.notEqual(getTokenKey(config.tokens[0]), getTokenKey(config.tokens[1]));
  // a flat fee on an NFT is paid in the chain's coin when it names no token
  assert.deepEqual(read([{ chainId: 1, type: 'erc721', address: nft, fees: { [feeRecipient]: { amount: '1' } } }]).tokens[0].fees, [
    { recipient: feeRecipient, amount: 1n },
  ]);
  // a list is at most 64 entries long
  const many = (count) => Array.from({ length: count }, (_, index) => ({ chainId: index + 1, type: 'native' }));
  assert.equal(read(many(64)).tokens.length, 64);
  assert.equal(read(many(65)), undefined);
});

test('computes every fee owed on top of a tip, each from the tip alone', () => {
  const config = getTippingConfig(exampleCommunity);
  const [native, usdcToken, daiToken, nftWithFee, nftFree] = config.tokens;
  // 2% of 1 ETH, paid in the native coin
  assert.deepEqual(getOwedFees(native, 10n ** 18n), [{ recipient: feeRecipient, token: undefined, amount: 2n * 10n ** 16n }]);
  // 2.5% of 10 USDC to each of two recipients, paid in USDC: no fee is a share of another
  assert.deepEqual(getOwedFees(usdcToken, 10000000n), [
    { recipient: feeRecipient, token: usdc.toLowerCase(), amount: 250000n },
    { recipient: zeroAddress, token: usdc.toLowerCase(), amount: 250000n },
  ]);
  // rounds down, as the contract does: 2.5% of 39 base units is 0, of 40 it is 1
  assert.deepEqual(
    getOwedFees(usdcToken, 39n).map((fee) => fee.amount),
    [0n, 0n],
  );
  assert.deepEqual(
    getOwedFees(usdcToken, 40n).map((fee) => fee.amount),
    [1n, 1n],
  );
  // flat, whatever the tip
  assert.deepEqual(getOwedFees(daiToken, 1n), [{ recipient: feeRecipient, token: dai.toLowerCase(), amount: 500000000000000000n }]);
  // an NFT's flat fee is paid in the ERC-20 the entry names, or in the chain's coin when it names none
  assert.deepEqual(getOwedFees(nftWithFee, 0n), [{ recipient: feeRecipient, token: usdc.toLowerCase(), amount: 1000000n }]);
  assert.deepEqual(getOwedFees({ ...nftWithFee, fees: [{ recipient: feeRecipient, amount: 7n }] }, 0n), [{ recipient: feeRecipient, token: undefined, amount: 7n }]);
  assert.deepEqual(getOwedFees(nftFree, 0n), []);
  // four decimals of a percent, with integers: 0.0001% of a million is 1
  assert.equal(getOwedFees({ ...usdcToken, fees: [{ recipient: feeRecipient, percent: '0.0001' }] }, 1000000n)[0].amount, 1n);
  assert.equal(getOwedFees({ ...usdcToken, fees: [{ recipient: feeRecipient, percent: '100' }] }, 7n)[0].amount, 7n);

  // a tip for which a fee comes to 0 reaches its recipient and is never accepted, so it is not sent
  const noMinimum = { ...usdcToken, minAmount: undefined };
  assert.match(getTipAmountError(noMinimum, 39n), /too small/);
  assert.equal(getTipAmountError(noMinimum, 40n), undefined);
});

test('parses and formats amounts in base units', () => {
  assert.equal(parseTokenAmount('1.5', 6), 1500000n);
  assert.equal(parseTokenAmount(' 2 ', 18), 2n * 10n ** 18n);
  for (const invalid of ['', '0', '-1', '1e3', 'abc', '1.', '.5', '1.1234567']) {
    assert.equal(parseTokenAmount(invalid, 6), undefined, invalid);
  }
  assert.equal(formatTokenAmount(1500000n, 6), '1.5');
  const usdcToken = getTippingConfig(exampleCommunity).tokens[1];
  assert.equal(getTipAmountError(usdcToken, 1000000n), undefined);
  assert.equal(getTipAmountError(usdcToken, 999999n), 'below the minimum tip');
  assert.equal(getTipAmountError(usdcToken, undefined), 'invalid amount');
});

test('builds the claim a tipper publishes, with a transaction for every fee the tip owes', () => {
  assert.deepEqual(buildTipClaim(1, txHash), { chainId: 1, txHash });
  assert.deepEqual(buildTipClaim(1, txHash, {}), { chainId: 1, txHash });
  assert.deepEqual(buildTipClaim(11155111, txHash, { [feeRecipient]: feeTxHash }), { chainId: 11155111, txHash, feeTxHashes: { [feeRecipient]: feeTxHash } });
  // a fee in the tip's own transaction names that transaction, and two fees can share one
  assert.deepEqual(buildTipClaim(1, txHash, { [feeRecipient]: txHash, [zeroAddress]: txHash }), {
    chainId: 1,
    txHash,
    feeTxHashes: { [feeRecipient]: txHash, [zeroAddress]: txHash },
  });
  // recipients and hashes are written in lowercase
  const upper = (hash) => hash.toUpperCase().replace('0X', '0x');
  assert.deepEqual(buildTipClaim(1, upper(txHash), { [usdc]: upper(feeTxHash) }), { chainId: 1, txHash, feeTxHashes: { [usdc.toLowerCase()]: feeTxHash } });
  for (const chainId of ['eth', '1', 0, -1, 1.5, undefined]) {
    assert.throws(() => buildTipClaim(chainId, txHash));
  }
  assert.throws(() => buildTipClaim(1, '0x1234'));
  assert.throws(() => buildTipClaim(1, txHash, { [feeRecipient]: 'nope' }));
  assert.throws(() => buildTipClaim(1, txHash, { 'community.eth': feeTxHash }));
  assert.throws(() => buildTipClaim(1, txHash, { [usdc]: feeTxHash, [usdc.toLowerCase()]: feeTxHash }));
  assert.throws(() => buildTipClaim(1, txHash, { [feeRecipient]: feeTxHash, [zeroAddress]: feeTxHash, [nft]: feeTxHash }));
  // the claim has these three members and no other: a community rejects any other one
  assert.deepEqual(Object.keys(buildTipClaim(1, txHash, { [feeRecipient]: feeTxHash })), ['chainId', 'txHash', 'feeTxHashes']);
  const claim = buildTipClaim(1, txHash);
  // the claim is the pre-answer of the tipping challenge: JSON text under its index, as a string key
  assert.deepEqual(getTipClaimPublishOptions(claim, 2), { challengeRequest: { challengeAnswers: { 2: JSON.stringify(claim) } } });
  assert.deepEqual(Object.keys(getTipClaimPublishOptions(claim, 0).challengeRequest.challengeAnswers), ['0']);
});

test('reads the tip a community wrote, and sums tips per token', () => {
  const from = '0x4444444444444444444444444444444444444444';
  const to = '0x5555555555555555555555555555555555555555';
  const usdcTip = (amount) => v1({ chainId: 1, txHash, type: 'erc20', token: usdc, from, to, amount });
  const nftTip = v1({ chainId: 1, txHash, type: 'erc721', token: nft, from, to, tokenId: '7' });
  assert.deepEqual(getTip({ tip: usdcTip('1500000') }), { chainId: 1, txHash, type: 'erc20', token: usdc, from, to, fees: [], amount: 1500000n });
  assert.deepEqual(getTip({ tip: v1({ chainId: 1, txHash, type: 'native', from, to, amount: '5' }) }).amount, 5n);
  assert.equal(getTip({ tip: nftTip }).tokenId, '7');
  // a hash is compared by its value, so it is read in lowercase
  assert.equal(getTip({ tip: { ...usdcTip('1'), txHash: txHash.toUpperCase().replace('0X', '0x') } }).txHash, txHash);
  for (const invalid of [
    undefined,
    {},
    { tip: 'x' },
    { tip: usdcTip(15) },
    { tip: usdcTip('1.5') },
    { tip: { ...usdcTip('1'), type: 'erc1155' } },
    { tip: { ...usdcTip('1'), chainId: '1' } },
    { tip: { ...usdcTip('1'), chainId: 0 } },
    { tip: { ...usdcTip('1'), chainId: undefined, chainTicker: 'eth' } },
    { tip: { ...usdcTip('1'), token: undefined } },
    // an address is 0x and 40 hex digits, all lowercase or with its checksum, never a name
    { tip: { ...usdcTip('1'), to: 'someone.eth' } },
    { tip: { ...usdcTip('1'), from: `0xB${usdc.substring(3).toLowerCase()}` } },
    { tip: { ...usdcTip('1'), txHash: '0x1234' } },
    // exactly one of amount and tokenId
    { tip: { ...usdcTip('1'), tokenId: '7' } },
    { tip: { ...nftTip, amount: '1' } },
    { tip: { ...nftTip, tokenId: undefined } },
    // a native tip names no token
    { tip: v1({ chainId: 1, txHash, type: 'native', token: usdc, from, to, amount: '5' }) },
    // a member the record does not have
    { tip: { ...usdcTip('1'), note: 'thanks' } },
  ]) {
    assert.equal(getTip(invalid), undefined, JSON.stringify(invalid));
  }

  assert.deepEqual(sumTips([getTip({ tip: usdcTip('1500000') }), getTip({ tip: usdcTip('500000') }), getTip({ tip: nftTip })]), [
    { chainId: 1, type: 'erc20', token: usdc, amount: 2000000n, count: 2 },
    { chainId: 1, type: 'erc721', token: nft, amount: undefined, count: 1 },
  ]);
  // the same token contract address on another chain is totalled apart
  assert.deepEqual(sumTips([getTip({ tip: usdcTip('1') }), getTip({ tip: { ...usdcTip('2'), chainId: 10 } })]), [
    { chainId: 1, type: 'erc20', token: usdc, amount: 1n, count: 1 },
    { chainId: 10, type: 'erc20', token: usdc, amount: 2n, count: 1 },
  ]);
  // a total is of what reached recipients: a fee is not added to it
  const withFee = getTip({ tip: { ...usdcTip('100'), fees: { [feeRecipient]: { txHash: feeTxHash, amount: '5', token: usdc } } } });
  assert.deepEqual(sumTips([withFee]), [{ chainId: 1, type: 'erc20', token: usdc, amount: 100n, count: 1 }]);
  assert.deepEqual(sumTips([]), []);
});

// an author with a signing key and a wallet proven for it
const createWalletOf = async (account, publicKey, timestamp = 1700000000) => {
  const message = getWalletMessageToSign(getKeyAddressFromPublicKey(publicKey), account.address, timestamp);
  return { address: account.address, timestamp, signature: { signature: normalizeWalletSignature(await account.signMessage({ message })), type: 'eip191' } };
};
const createWallet = (publicKey, timestamp) => createWalletOf(privateKeyToAccount(generatePrivateKey()), publicKey, timestamp);
const createAuthor = async (publicKey, timestamp) => {
  const wallet = await createWallet(publicKey, timestamp);
  return { address: wallet.address, author: { wallets: { eth: wallet } }, signature: { publicKey } };
};
// the real validator needs the hooks and signed records: the tests stand in for it, and test it below
setCommentValidator(async () => undefined);
const tipperPublicKey = vector.publicKey;
const recipientPublicKey = '+X1OBktHFm0E1cwKLWu81Va0cAlVhj/i4snOqMz9X2k';

test('a tip is wallet-checked only when both wallet proofs verify and are its sender and receiver', async () => {
  const tipper = await createAuthor(tipperPublicKey);
  const recipient = await createAuthor(recipientPublicKey);
  const parent = { cid: 'parent', author: recipient.author, signature: recipient.signature };
  const tip = v1({ chainId: 1, txHash, type: 'erc20', token: usdc, from: tipper.address, to: recipient.address, amount: '1500000' });
  const reply = { cid: 'reply', parentCid: 'parent', author: tipper.author, signature: tipper.signature, tip };

  assert.deepEqual(await verifyTip(reply, parent), readTip(tip));
  // addresses are compared without regard to letter case
  assert.equal((await verifyTip({ ...reply, tip: { ...tip, from: tip.from.toLowerCase(), to: tip.to.toLowerCase() } }, parent)).amount, 1500000n);

  const stranger = await createAuthor(tipperPublicKey);
  const withWallet = (party, wallet) => ({ ...party, author: { wallets: { eth: wallet } } });
  // one address proven for both keys: by the tipper it is never a wallet of the recipient for that tip
  const sharedAccount = privateKeyToAccount(generatePrivateKey());
  const sharedFor = (publicKey) => createWalletOf(sharedAccount, publicKey);
  const failing = {
    'the tip names a sender the tipper did not publish': [{ ...reply, tip: { ...tip, from: stranger.address } }, parent],
    'the tip names a receiver the tipped author did not publish': [{ ...reply, tip: { ...tip, to: stranger.address } }, parent],
    'the tipper published no wallet': [{ ...reply, author: {} }, parent],
    'the tipped author published no wallet': [reply, { ...parent, author: { wallets: {} } }],
    // a wallet entry copied from another author: the address matches the tip, the proof names another key
    'the tipper wallet is proven for another key': [{ ...reply, signature: { publicKey: recipientPublicKey } }, parent],
    'the tipped author wallet is proven for another key': [reply, { ...parent, signature: { publicKey: tipperPublicKey } }],
    // one author with two wallets tipping their own comment
    'the reply and the tipped comment are signed by the same key': [
      { ...reply, tip: { ...tip, to: stranger.address } },
      { ...parent, author: stranger.author, signature: stranger.signature },
    ],
    'the receiver is a wallet the tipper proved too': [
      { ...reply, author: { wallets: { eth: tipper.author.wallets.eth, other: await sharedFor(tipperPublicKey) } }, tip: { ...tip, to: sharedAccount.address } },
      { ...parent, author: { wallets: { eth: await sharedFor(recipientPublicKey) } } },
    ],
    'the tipper proof has v as 0 or 1': [
      withWallet(reply, { ...tipper.author.wallets.eth, signature: { signature: toV01(tipper.author.wallets.eth.signature.signature), type: 'eip191' } }),
      parent,
    ],
    'the tipped author proof is the high s twin': [
      reply,
      withWallet(parent, { ...recipient.author.wallets.eth, signature: { signature: toHighS(recipient.author.wallets.eth.signature.signature), type: 'eip191' } }),
    ],
    'the tipped author proof is not eip191': [
      reply,
      withWallet(parent, { ...recipient.author.wallets.eth, signature: { ...recipient.author.wallets.eth.signature, type: 'sol' } }),
    ],
    'the reply is not a reply to the tipped comment': [{ ...reply, parentCid: 'other' }, parent],
    'the tipped comment is not loaded': [reply, undefined],
    'the reply has no key': [{ ...reply, signature: undefined }, parent],
    'the tip is malformed': [{ ...reply, tip: { ...tip, amount: 15 } }, parent],
    'the record names no contract': [{ ...reply, tip: { ...tip, contract: undefined } }, parent],
  };
  for (const [label, [failingReply, failingParent]] of Object.entries(failing)) {
    assert.equal(await verifyTip(failingReply, failingParent), undefined, label);
  }
  // the shared wallet does count for the recipient when the tipper has not proven it
  const sharedParent = { ...parent, author: { wallets: { eth: await sharedFor(recipientPublicKey) } } };
  assert.notEqual(await verifyTip({ ...reply, tip: { ...tip, to: sharedAccount.address } }, sharedParent), undefined);
  // the ticker a wallet is published under selects nothing: any proven entry counts, on either side
  const otherTipperWallet = await createWallet(tipperPublicKey);
  const anyKey = [
    { ...reply, author: { wallets: { matic: tipper.author.wallets.eth } } },
    { ...reply, author: { wallets: { eth: otherTipperWallet, zzz: tipper.author.wallets.eth } } },
    // an entry that does not verify next to the one that does
    { ...reply, author: { wallets: { eth: recipient.author.wallets.eth, base: tipper.author.wallets.eth } } },
  ];
  for (const anyKeyReply of anyKey) {
    assert.notEqual(await verifyTip(anyKeyReply, parent), undefined);
  }
  assert.notEqual(await verifyTip(reply, { ...parent, author: { wallets: { 'some label': recipient.author.wallets.eth } } }), undefined);
  // the tip's chain id is not matched against any wallet key either
  assert.equal((await verifyTip({ ...reply, tip: { ...tip, chainId: 11155111 } }, parent)).chainId, 11155111);

  // a proof dated more than 300 seconds ahead of the reader's clock
  assert.equal(await verifyTip(reply, parent, 1700000000 - 301), undefined);
  assert.notEqual(await verifyTip(reply, parent, 1700000000 - 300), undefined);

  // the same inputs give the same promise, which is what lets a component read it during render
  assert.equal(getVerifiedTip(reply, parent), getVerifiedTip({ ...reply }, { ...parent }));
  assert.notEqual(getVerifiedTip(reply, parent), getVerifiedTip({ ...reply, tip: { ...tip, amount: '2' } }, parent));
  assert.deepEqual(await getVerifiedTip(reply, parent), readTip(tip));
  assert.equal(await getVerifiedTip({ cid: 'reply', parentCid: 'parent' }, parent), undefined);
});

test('the total of a comment leaves out the tips that do not verify', async () => {
  const tipper = await createAuthor(tipperPublicKey);
  const recipient = await createAuthor(recipientPublicKey);
  const stranger = await createAuthor(tipperPublicKey);
  const parent = { cid: 'parent', author: recipient.author, signature: recipient.signature };
  const usdcTip = (amount, from = tipper.address) => v1({ chainId: 1, txHash, type: 'erc20', token: usdc, from, to: recipient.address, amount });
  const reply = (cid, tip, parentCid = 'parent') => ({ cid, parentCid, author: tipper.author, signature: tipper.signature, tip });
  const replies = [
    reply('a', usdcTip('1500000')),
    reply('b', usdcTip('500000')),
    reply('c', v1({ chainId: 1, txHash, type: 'erc721', token: nft, from: tipper.address, to: recipient.address, tokenId: '7' })),
    // a tip whose sender is not the tipper's proven wallet
    reply('d', usdcTip('9000000', stranger.address)),
    // a tipper whose wallet entry was copied from someone else
    { ...reply('e', usdcTip('9000000', stranger.address)), author: stranger.author, signature: { publicKey: recipientPublicKey } },
    { cid: 'f', parentCid: 'parent', content: 'no tip' },
    reply('g', { broken: true }),
    // a tip on a nested reply, as a flat sort lists it
    reply('h', usdcTip('9000000'), 'other'),
    undefined,
  ];
  assert.deepEqual(
    getTipReplies(parent, replies).map(({ cid }) => cid),
    ['a', 'b', 'c', 'd', 'e'],
  );
  assert.deepEqual(await getVerifiedTipTotals(parent, replies), [
    { chainId: 1, type: 'erc20', token: usdc, amount: 2000000n, count: 2 },
    { chainId: 1, type: 'erc721', token: nft, amount: undefined, count: 1 },
  ]);
  assert.equal(getVerifiedTipTotals(parent, replies), getVerifiedTipTotals(parent, [...replies]));
  // the list checks each reply on its own and says which part failed: a, b, c verify, d and e do not
  const checks = await Promise.all(getTipReplies(parent, replies).map((tipReply) => getTipCheck(tipReply, parent)));
  assert.deepEqual(
    checks.map((check) => check && getTipCheckError(check)),
    [undefined, undefined, undefined, 'the sender is not a wallet the tipper proved', 'the tipper and the tipped author are the same key'],
  );
  assert.deepEqual(checks[3], { tip: getTip(replies[3]), isReplyToParent: true, differentAuthors: true, senderProven: false, receiverProven: true });
  assert.equal(getTipCheck(replies[0], parent), getTipCheck({ ...replies[0] }, { ...parent }));
  // no tip to check, or the tipped comment is not loaded
  assert.equal(await getTipCheck(replies[5], parent), undefined);
  assert.equal(getTipCheckError(await checkTip(replies[0], undefined)), 'the tipped comment is not loaded, or this is not a reply to it');
  assert.equal(
    getTipCheckError(await checkTip(replies[0], { ...parent, author: { wallets: {} } })),
    'the receiver is not a wallet the tipped author proved, or the tipper proved it too',
  );
  assert.deepEqual(await getVerifiedTipTotals(undefined, replies), []);
  assert.deepEqual(await getVerifiedTipTotals(parent, undefined), []);
  assert.deepEqual(await getVerifiedTipTotals(parent, [replies[5]]), []);
  // the tipped comment's own wallet no longer proven: nothing counts
  assert.deepEqual(await getVerifiedTipTotals({ ...parent, signature: { publicKey: tipperPublicKey } }, replies), []);
});

test('a tip is sent to the eth entry if it verifies, otherwise to the first proven entry by key', async () => {
  const publicKey = recipientPublicKey;
  const [eth, arb, base, matic] = await Promise.all([createWallet(publicKey), createWallet(publicKey), createWallet(publicKey), createWallet(publicKey)]);
  // proven for another author's key, so not a proof of this author
  const copied = await createWallet(tipperPublicKey);
  const party = (wallets) => ({ cid: 'comment', author: { wallets }, signature: { publicKey } });
  const recipientOf = async (...args) => (await getTipRecipient(...args)).address;

  assert.equal(await recipientOf(party({ matic, eth, arb })), eth.address);
  // no eth entry: the first by key, whatever order the object lists them in
  assert.equal(await recipientOf(party({ matic, base, arb })), arb.address);
  // an eth entry that does not verify is passed over, and so is every other one that does not
  assert.equal(await recipientOf(party({ eth: copied, arb: copied, matic, base })), base.address);
  assert.equal(await recipientOf(party({ eth: { ...eth, address: 'someone.eth' }, matic })), matic.address);
  // keys sort by code unit, so upper case comes before lower case
  assert.equal(await recipientOf(party({ matic, Zeta: arb })), arb.address);
  // an address the tipper has proven too is not a recipient: the eth entry is skipped, then the first other
  assert.equal(await recipientOf(party({ matic, eth, arb }), { tipperAddresses: [eth.address.toLowerCase()] }), arb.address);
  assert.deepEqual(await getTipRecipient(party({ matic, eth }), { tipperAddresses: [eth.address, matic.address] }), { address: undefined, feeRecipientLeftOut: false });
  // An address that receives a fee of the token entry is left out too: the community rejects a tip to it.
  // The user is told, since the author could be tipped in another token.
  assert.deepEqual(await getTipRecipient(party({ matic, eth, arb }), { feeRecipients: [eth.address.toLowerCase()] }), {
    address: arb.address,
    feeRecipientLeftOut: true,
  });
  assert.deepEqual(await getTipRecipient(party({ eth }), { feeRecipients: [eth.address] }), { address: undefined, feeRecipientLeftOut: true });
  // a wallet that receives a fee and would not have been chosen anyway was not left out of anything: the eth entry is paid either way
  assert.deepEqual(await getTipRecipient(party({ base, eth }), { feeRecipients: [base.address] }), { address: eth.address, feeRecipientLeftOut: false });
  // an entry that does not verify is not one that was left out for a fee
  assert.deepEqual(await getTipRecipient(party({ eth: copied, matic }), { feeRecipients: [copied.address] }), { address: matic.address, feeRecipientLeftOut: false });
  assert.deepEqual(await getTipRecipient(party({ matic, eth, arb }), { tipperAddresses: [eth.address], feeRecipients: [arb.address] }), {
    address: matic.address,
    feeRecipientLeftOut: true,
  });
  for (const wallets of [undefined, {}, { eth: copied }, { eth: 'nope', matic: null }]) {
    assert.equal(await recipientOf(party(wallets)), undefined);
  }
  assert.equal(await recipientOf(undefined), undefined);
  // no key to verify against
  assert.equal(await recipientOf({ author: { wallets: { eth } } }), undefined);
  // dated more than 300 seconds ahead of the clock: not proven yet
  assert.equal(await recipientOf(party({ eth }), {}, 1700000000 - 301), undefined);

  assert.deepEqual(await getProvenWalletAddresses(party({ matic, eth: copied, base, arb })), [arb.address, base.address, matic.address]);
  assert.deepEqual(await getProvenWalletAddresses(party({ eth })), [eth.address]);
  assert.deepEqual(await getProvenWalletAddresses(party(undefined)), []);
  // dated more than 300 seconds ahead of the clock: not proven yet
  assert.deepEqual(await getProvenWalletAddresses(party({ eth }), 1700000000 - 301), []);
  // the wallets a tip can be paid to are the tipped author's without the tipper's
  assert.deepEqual(getTipRecipientWallets([eth.address, arb.address], [arb.address.toLowerCase()]), [eth.address]);
});

// a JSON-RPC endpoint that reports one chain id, fails every other call, and records what it was asked
const startRpc = async (chainId) => {
  const methods = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const { id, method } = JSON.parse(body);
      methods.push(method);
      const result = method === 'eth_chainId' ? { result: `0x${chainId.toString(16)}` } : { error: { code: -32601, message: 'not available in this test' } };
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id, ...result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, methods, close: () => new Promise((resolve) => server.close(resolve)) };
};

test('nothing is sent through an RPC that reports another chain id than the token names', async () => {
  const sepolia = await startRpc(11155111);
  try {
    await ensureRpcChainId(sepolia.url, 11155111);
    await assert.rejects(ensureRpcChainId(sepolia.url, 1), /reports chain id 11155111\. Nothing was sent/);

    const privateKey = `0x${'02'.repeat(32)}`;
    const to = '0x5555555555555555555555555555555555555555';
    const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    for (const token of [
      { chainId: 1, type: 'native' },
      { chainId: 1, type: 'erc20', address: usdc },
      { chainId: 1, type: 'erc721', address: nft },
    ]) {
      sepolia.methods.length = 0;
      await assert.rejects(signTransfer({ rpcUrl: sepolia.url, privateKey, token, to, amountOrTokenId: 1n, parentBinding, nonce: 0 }), /reports chain id 11155111/);
      // refused on the chain id alone: no nonce, gas or send was asked for
      assert.deepEqual(sepolia.methods, ['eth_chainId']);
    }

    // on the right chain the transfer goes on to the RPC, which this test endpoint then fails
    sepolia.methods.length = 0;
    await assert.rejects(
      signTransfer({ rpcUrl: sepolia.url, privateKey, token: { chainId: 11155111, type: 'native' }, to, amountOrTokenId: 1n, parentBinding, nonce: 0 }),
      (error) => !/reports chain id/.test(error.message),
    );
    assert.ok(sepolia.methods.length > 1);
    assert.ok(!sepolia.methods.includes('eth_sendRawTransaction'));
  } finally {
    await sepolia.close();
  }
});

test('reads the fees a tip record carries, each under its recipient', () => {
  const from = '0x4444444444444444444444444444444444444444';
  const to = '0x5555555555555555555555555555555555555555';
  const fee = { txHash: feeTxHash, amount: '250000', token: usdc };
  const base = v1({ chainId: 1, txHash, type: 'erc20', token: usdc, from, to, amount: '10000000' });
  const tip = getTip({ tip: { ...base, fees: { [feeRecipient]: fee, [zeroAddress]: { ...fee, txHash } } } });
  assert.deepEqual(tip.fees, [
    { recipient: feeRecipient, txHash: feeTxHash, amount: 250000n, token: usdc.toLowerCase() },
    { recipient: zeroAddress, txHash, amount: 250000n, token: usdc.toLowerCase() },
  ]);
  // a fee in the native coin names no token, and a key written with its checksum is read in lowercase
  assert.deepEqual(getTip({ tip: { ...base, fees: { [dai]: { txHash: feeTxHash, amount: '7' } } } }).fees, [
    { recipient: dai.toLowerCase(), txHash: feeTxHash, amount: 7n },
  ]);
  // every transaction the record names, once each: two fees can share one, with each other or with the tip
  assert.deepEqual(getTipTransactionKeys(tip), [`1\n${txHash}`, `1\n${feeTxHash}`]);
  assert.deepEqual(getTipTransactionKeys(getTip({ tip: base })), [`1\n${txHash}`]);
  for (const fees of [
    {},
    [],
    'x',
    { [feeRecipient]: { ...fee, amount: 'x' } },
    { [feeRecipient]: { ...fee, txHash: 'x' } },
    { [feeRecipient]: { ...fee, token: 'usdc.eth' } },
    // the shape before BSIP-24 named the recipient inside the fee
    { [feeRecipient]: { ...fee, to: feeRecipient } },
    { 'community.eth': fee },
    { [feeRecipient]: fee, [zeroAddress]: fee, [nft]: fee },
    { [dai]: fee, [dai.toLowerCase()]: fee },
    // a tip paid to a fee's recipient is never accepted, so such a record does not have the format
    { [to]: fee },
  ]) {
    assert.equal(getTip({ tip: { ...base, fees } }), undefined, JSON.stringify(fees));
  }
  // the single fee of the shape before BSIP-24 is a record this client cannot check
  assert.equal(getTip({ tip: { ...base, fee: { ...fee, to: feeRecipient } } }), undefined);
  // only these two addresses make a fee a burned one
  assert.equal(isBurnAddress(zeroAddress), true);
  assert.equal(isBurnAddress('0x000000000000000000000000000000000000dEaD'), true);
  assert.equal(isBurnAddress(feeRecipient), false);
});

test('every case of the BSIP-22 test vectors comes out as the BSIP says', async () => {
  assert.equal(vectors.cases.length, 26);
  for (const vectorCase of vectors.cases) {
    const key = vectorCase.authorKey === 'other' ? vectors.otherKey.address : vectors.authorKey.address;
    const { outcome } = await verifyWalletProof(vectorCase.entry, key, vectorCase.verifierTime);
    assert.equal(outcome, vectorCase.outcome, vectorCase.name);
  }
});

test('the parent binding is the 65 byte suffix of the contract', () => {
  const parentCid = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  const suffix = '0xa1616da16762736f2d74697058209e70d347eb27e5edfa2b03409b020ecdaba0997a7a4806a5c441694ea6bf9b5d002e0280218021802180218021802180218021';
  assert.equal(getParentBindingSuffix(parentCid), suffix);
  assert.equal((suffix.length - 2) / 2, 65);
  // hashed as written
  assert.notEqual(getParentBindingSuffix(parentCid.toLowerCase()), suffix);
  assert.equal(hasParentBinding(suffix, parentCid), true);
  assert.equal(hasParentBinding(`0xa9059cbb${suffix.substring(2)}`, parentCid), true);
  // nothing may follow it, and it names one parent
  assert.equal(hasParentBinding(`${suffix}00`, parentCid), false);
  assert.equal(hasParentBinding('0x', parentCid), false);
  assert.equal(hasParentBinding(suffix, 'QmbWqxBEKC3P8tqsKc98xmWNzrzDtRLMiMPL8wBuTGsMnR'), false);
});

test('a tip verified under another contract is not read, and fees are limited to four decimals', () => {
  const tip = { chainId: 1, txHash, type: 'native', from: feeRecipient, to: nft, amount: '1' };
  assert.equal(getTip({ tip: { ...tip, contract: 'tipping/v1' } }).chainId, 1);
  // the contract is the exact string: a record that names none, or another one, can't be checked here
  assert.equal(getTip({ tip }), undefined);
  assert.equal(getTip({ tip: { ...tip, contract: 'tipping/v2' } }), undefined);
  const tokens = (fee) => getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify([{ chainId: 1, type: 'native', fees: { [feeRecipient]: fee } }]) }));
  assert.equal(tokens({ percent: '2.5001' }).tokens.length, 1);
  assert.equal(tokens({ percent: '100' }).tokens.length, 1);
  for (const percent of ['2.50001', '0', '0.0000', '100.0001', '101', '-1', '2.', '.5']) {
    assert.equal(tokens({ percent }), undefined, percent);
  }
});

test('a pending tip sends its fees first and the tip right behind them, and only what was not sent', () => {
  const fee = { recipient: feeRecipient, amount: '20000000000000' };
  const burned = { recipient: zeroAddress, amount: '20000000000000' };
  const hash = (digit) => `0x${digit.repeat(64)}`;
  // fresh: all go out back to back
  assert.deepEqual(getTipSendPlan({ fees: [fee, burned] }), { sendFees: [true, true], sendTip: true });
  // no fee owed: only the tip
  assert.deepEqual(getTipSendPlan({}), { sendFees: [], sendTip: true });
  assert.deepEqual(getTipSendPlan({ fees: [] }), { sendFees: [], sendTip: true });
  // resumed after a reload with only one fee sent: the rest goes now, and that fee is not paid twice
  assert.deepEqual(getTipSendPlan({ fees: [{ ...fee, txHash: hash('a') }, burned] }), { sendFees: [false, true], sendTip: true });
  // all sent but not mined: nothing is sent, the resume only waits
  assert.deepEqual(getTipSendPlan({ fees: [{ ...fee, txHash: hash('a') }], txHash: hash('b') }), { sendFees: [false], sendTip: false });
  // the tip sent but a fee not (its send failed after the tip, or it was dropped): that fee is sent
  assert.deepEqual(getTipSendPlan({ fees: [fee], txHash: hash('b') }), { sendFees: [true], sendTip: false });
});

test('the transactions of a tip are judged together once all are waited for', () => {
  const ok = { ok: true };
  const reverted = { ok: false, error: 'transaction 0xaa reverted' };
  assert.deepEqual(getTipSettleOutcome(ok, [ok, ok]), { type: 'mined' });
  assert.deepEqual(getTipSettleOutcome(ok, []), { type: 'mined' });
  assert.deepEqual(getTipSettleOutcome(ok), { type: 'mined' });
  // a fee failed after the tip went out: the tip stands and the fee can be sent again
  assert.deepEqual(getTipSettleOutcome(ok, [reverted]), { type: 'fee-failed', error: reverted.error });
  assert.deepEqual(getTipSettleOutcome(ok, [ok, reverted]), { type: 'fee-failed', error: reverted.error });
  // a failed tip leaves nothing to claim, whatever happened to the fees
  assert.deepEqual(getTipSettleOutcome(reverted, [ok]), { type: 'tip-failed', error: reverted.error });
  assert.deepEqual(getTipSettleOutcome(reverted, [reverted]), { type: 'tip-failed', error: reverted.error });
  assert.deepEqual(getTipSettleOutcome(reverted), { type: 'tip-failed', error: reverted.error });
});

// an RPC that serves what signing a transfer reads, and keeps the raw transactions it is sent
// every stub RPC is closed when the suite ends, so a test that fails before its own close() cannot keep the run alive
const openChains = [];
after(() => Promise.all(openChains.map((chain) => chain.close())));

const fail = (error) => {
  throw error;
};

const simulatedBlock = {
  number: '0x11',
  hash: `0x${'33'.repeat(32)}`,
  parentHash: `0x${'11'.repeat(32)}`,
  timestamp: '0x2',
  baseFeePerGas: '0x3b9aca00',
  gasLimit: '0x1c9c380',
  gasUsed: '0x1',
  transactions: [],
  uncles: [],
  difficulty: '0x0',
  nonce: '0x0000000000000000',
  miner: `0x${'00'.repeat(20)}`,
};

const startChain = async ({
  known = [],
  sendError,
  latestNonce = 0,
  callError,
  lookupError,
  receipt,
  receiptError,
  transaction,
  head,
  simulation,
  callResult = 6,
} = {}) => {
  const sent = [];
  const handlers = {
    eth_chainId: () => '0xaa36a7',
    // one simulated block holding one call, served only where a test sets its outcome
    ...(simulation !== undefined && { eth_simulateV1: () => [{ ...simulatedBlock, calls: [simulation] }] }),
    // the chain's head, served only where a test sets one
    ...(head !== undefined && { eth_blockNumber: () => `0x${head.toString(16)}` }),
    eth_getBlockByNumber: () => ({
      number: '0x10',
      hash: `0x${'11'.repeat(32)}`,
      parentHash: `0x${'22'.repeat(32)}`,
      timestamp: '0x1',
      baseFeePerGas: '0x3b9aca00',
      gasLimit: '0x1c9c380',
      gasUsed: '0x0',
      transactions: [],
      uncles: [],
      difficulty: '0x0',
      nonce: '0x0000000000000000',
      miner: `0x${'00'.repeat(20)}`,
    }),
    eth_maxPriorityFeePerGas: () => '0x3b9aca00',
    eth_gasPrice: () => '0x77359400',
    eth_estimateGas: () => '0x6000',
    // every contract read answers with one number: 6 unless a test sets it, which is a valid decimals() and not a valid symbol()
    eth_call: () => {
      if (callError) {
        throw callError;
      }
      return `0x${callResult.toString(16).padStart(64, '0')}`;
    },
    eth_getTransactionCount: ({ params }) => (params[1] === 'latest' ? `0x${latestNonce.toString(16)}` : '0x0'),
    eth_getTransactionReceipt: ({ params }) => {
      if (receiptError) {
        throw receiptError;
      }
      return (typeof receipt === 'function' ? receipt(params[0]) : receipt) ?? null;
    },
    eth_getTransactionByHash: ({ params }) =>
      transaction
        ? typeof transaction === 'function'
          ? transaction(params[0])
          : transaction
        : lookupError
          ? fail(lookupError)
          : known.includes(params[0])
            ? { hash: params[0], blockNumber: null }
            : null,
    eth_sendRawTransaction: ({ params }) => {
      sent.push(params[0]);
      if (sendError) {
        throw sendError;
      }
      return `0x${'ab'.repeat(32)}`;
    },
  };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const call = JSON.parse(body);
      let result;
      try {
        result = handlers[call.method]
          ? { result: handlers[call.method](call) }
          : { error: { code: -32601, message: `the method ${call.method} does not exist/is not available` } };
      } catch (error) {
        result = { error: { code: -32000, message: error.message } };
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, ...result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const chain = { url: `http://127.0.0.1:${server.address().port}`, sent, close: () => new Promise((resolve) => server.close(() => resolve())) };
  openChains.push(chain);
  return chain;
};

test('a transfer is signed with a known hash, before anything is broadcast, and with the fees it is priced at', async () => {
  const chain = await startChain();
  try {
    const privateKey = `0x${'02'.repeat(32)}`;
    const to = '0x5555555555555555555555555555555555555555';
    const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    const options = { rpcUrl: chain.url, privateKey, token: { chainId: 11155111, type: 'native' }, to, amountOrTokenId: 5n, parentBinding };
    const fee = await signTransfer({ ...options, nonce: 7 });
    const tip = await signTransfer({ ...options, nonce: 8 });
    // signing sends nothing: the hash is the record of what may be in the mempool
    assert.deepEqual(chain.sent, []);
    assert.equal(fee.hash, keccak256(fee.raw));
    assert.notEqual(fee.hash, tip.hash);
    const parsed = parseTransaction(fee.raw);
    assert.equal(parsed.nonce, 7);
    assert.equal(parsed.chainId, 11155111);
    assert.equal(parsed.to.toLowerCase(), to);
    assert.equal(parsed.value, 5n);
    assert.equal(parsed.data, parentBinding);
    // the send is priced as the simulation counted it, which is the fee cap and not the gas price
    const { gas, gasPrice } = await simulateTransfer(options);
    assert.equal(gas, 0x6000n);
    assert.equal(parsed.maxFeePerGas, gasPrice);
    assert.equal(parseTransaction(tip.raw).nonce, 8);
  } finally {
    await chain.close();
  }
});

test('a saved transfer is broadcast again only when the RPC does not know it', async () => {
  const hash = `0x${'cd'.repeat(32)}`;
  const raw = '0x02';
  // not known: sent
  const fresh = await startChain();
  try {
    await ensureBroadcast(fresh.url, { hash, raw });
    assert.deepEqual(fresh.sent, [raw]);
  } finally {
    await fresh.close();
  }
  // known, pending or mined: nothing is sent, so a resume never signs or sends a second one
  const known = await startChain({ known: [hash] });
  try {
    await ensureBroadcast(known.url, { hash, raw });
    assert.deepEqual(known.sent, []);
  } finally {
    await known.close();
  }
  // another node of the RPC already has it: that is not a failure
  const raced = await startChain({ sendError: Error('already known') });
  try {
    await ensureBroadcast(raced.url, { hash, raw });
    assert.equal(raced.sent.length, 1);
  } finally {
    await raced.close();
  }
  // the RPC's error is passed on as it is: it does not say whether the transaction was taken
  const refused = await startChain({ sendError: Error('nonce too low') });
  try {
    await assert.rejects(ensureBroadcast(refused.url, { hash, raw }), /nonce too low/);
  } finally {
    await refused.close();
  }
  // "unknown transaction" contains "known transaction" and is not "already known"
  const unknown = await startChain({ sendError: Error('unknown transaction') });
  try {
    await assert.rejects(ensureBroadcast(unknown.url, { hash, raw }), /unknown transaction/);
  } finally {
    await unknown.close();
  }
  // no answer at all
  const gone = await startChain();
  const goneUrl = gone.url;
  await gone.close();
  await assert.rejects(ensureBroadcast(goneUrl, { hash, raw }));
});

test('a signed transfer is dead only when another transaction used its nonce and it is not found', async () => {
  const options = (rpcUrl) => ({
    rpcUrl,
    privateKey: `0x${'02'.repeat(32)}`,
    token: { chainId: 11155111, type: 'native' },
    to: '0x5555555555555555555555555555555555555555',
    amountOrTokenId: 1n,
    parentBinding: getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'),
  });
  const from = privateKeyToAccount(`0x${'02'.repeat(32)}`).address;
  const probe = await startChain();
  const signed = await signTransfer({ ...options(probe.url), nonce: 5 });
  await probe.close();
  // the nonce is still free: the transaction may yet be sent, whatever the RPC said
  const free = await startChain({ latestNonce: 5 });
  try {
    assert.equal(await isTransferDead(free.url, signed, from, 0), false);
  } finally {
    await free.close();
  }
  // the nonce is used and the transaction is not found, even after looking again: it can never be mined
  const used = await startChain({ latestNonce: 6 });
  try {
    assert.equal(await isTransferDead(used.url, signed, from, 0), true);
  } finally {
    await used.close();
  }
  // the nonce is used by this very transaction, which the RPC knows: not dead
  const mined = await startChain({ latestNonce: 6, known: [signed.hash] });
  try {
    assert.equal(await isTransferDead(mined.url, signed, from, 0), false);
  } finally {
    await mined.close();
  }
});

test('a proven address in any letter case is paid, also when its checksum would be wrong', async () => {
  const chain = await startChain();
  try {
    const mixedCase = '0x5050A4F4B3f9338C3472dcC01A87C76A144b3c9c';
    const signed = await signTransfer({
      rpcUrl: chain.url,
      privateKey: `0x${'02'.repeat(32)}`,
      token: { chainId: 11155111, type: 'erc20', address: usdc.toLowerCase() },
      to: mixedCase,
      amountOrTokenId: 1n,
      parentBinding: getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'),
      nonce: 0,
    });
    assert.ok(parseTransaction(signed.raw).data.toLowerCase().includes(mixedCase.substring(2).toLowerCase()));
  } finally {
    await chain.close();
  }
});

test('the nonce of a saved transaction is read back from it', async () => {
  const chain = await startChain();
  try {
    const options = {
      rpcUrl: chain.url,
      privateKey: `0x${'02'.repeat(32)}`,
      token: { chainId: 11155111, type: 'native' },
      to: '0x5555555555555555555555555555555555555555',
      amountOrTokenId: 1n,
      parentBinding: getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'),
    };
    for (const nonce of [0, 1, 30, 31]) {
      assert.equal(getSignedNonce((await signTransfer({ ...options, nonce })).raw), nonce);
    }
  } finally {
    await chain.close();
  }
});

test('token info: a failed read shows the address without decimals and is read again later, not cached as "no decimals"', async () => {
  const token = { chainId: 11155111, type: 'erc20', address: usdc.toLowerCase() };
  const down = await startChain({ callError: Error('execution reverted') });
  const first = getTokenInfo(down.url, token);
  // the same promise while it is remembered, so React's use() settles on it
  assert.equal(getTokenInfo(down.url, token), first);
  assert.equal((await first).decimals, undefined);
  assert.equal(getTokenInfo(down.url, token), first);
  await down.close();
  // a working node on the right chain gives the decimals
  const up = await startChain();
  assert.equal((await getTokenInfo(up.url, token)).decimals, 6);
  await up.close();
  // decimals from a node on another chain are never read
  const wrong = await startChain();
  assert.equal((await getTokenInfo(wrong.url, { ...token, chainId: 1 })).decimals, undefined);
  await wrong.close();
});

test('token addresses are read in lower case, and one with a wrong checksum is not offered', () => {
  const badChecksum =
    usdc.replace(/[a-f]/, (letter) => letter.toUpperCase()) === usdc
      ? usdc.replace(/[A-F]/, (letter) => letter.toLowerCase())
      : usdc.replace(/[a-f]/, (letter) => letter.toUpperCase());
  assert.equal(getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify([{ chainId: 1, type: 'erc20', address: badChecksum }]) })), undefined);
  const config = getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify([{ chainId: 1, type: 'erc20', address: usdc }]) }));
  assert.equal(config.tokens[0].address, usdc.toLowerCase());
});

test('a token listed twice makes the whole list invalid', () => {
  const read = (tokens) => getTippingConfig(communityWith({ [tokensOptionName]: JSON.stringify(tokens) }));
  assert.equal(
    read([
      { chainId: 1, type: 'native', fees: { [feeRecipient]: { percent: '1' } } },
      { chainId: 1, type: 'native' },
      { chainId: 1, type: 'erc20', address: usdc },
    ]),
    undefined,
  );
  // the same contract in two letter cases is the same token
  assert.equal(
    read([
      { chainId: 1, type: 'erc20', address: usdc },
      { chainId: 1, type: 'erc20', address: usdc.toLowerCase() },
    ]),
    undefined,
  );
  // and so is one contract listed under two types
  assert.equal(
    read([
      { chainId: 1, type: 'erc20', address: usdc },
      { chainId: 1, type: 'erc721', address: usdc },
    ]),
    undefined,
  );
  // on another chain it is another token
  assert.equal(
    read([
      { chainId: 1, type: 'erc20', address: usdc },
      { chainId: 10, type: 'erc20', address: usdc },
    ]).tokens.length,
    2,
  );
});

test('an RPC error on the lookup is not an answer that the transaction is unknown', async () => {
  const chain = await startChain({ lookupError: Error('rate limited') });
  const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  const signed = await signTransfer({
    rpcUrl: chain.url,
    privateKey: `0x${'02'.repeat(32)}`,
    token: { chainId: 11155111, type: 'native' },
    to: '0x5555555555555555555555555555555555555555',
    amountOrTokenId: 5n,
    parentBinding,
    nonce: 0,
  });
  await assert.rejects(ensureBroadcast(chain.url, signed), /rate limited|Unknown|HTTP|error/i);
  // nothing was sent on a lookup that could not answer
  assert.deepEqual(chain.sent, []);
  await chain.close();
});

test('checking a tip on chain: the tip is the first transfer between the two authors, and each fee an event of its own', async () => {
  const tipper = '0x1111111111111111111111111111111111111111';
  const recipient = '0x2222222222222222222222222222222222222222';
  const token = '0x3333333333333333333333333333333333333333';
  const feeTo = '0x4444444444444444444444444444444444444444';
  const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
  const pad = (address) => `0x${'0'.repeat(24)}${address.slice(2)}`;
  const topic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const hash = `0x${'cd'.repeat(32)}`;
  const feeHash = `0x${'ef'.repeat(32)}`;
  const base = {
    blockHash: `0x${'11'.repeat(32)}`,
    blockNumber: '0x10',
    transactionHash: hash,
    transactionIndex: '0x0',
    status: '0x1',
    from: tipper,
    to: token,
    cumulativeGasUsed: '0x1',
    gasUsed: '0x1',
    effectiveGasPrice: '0x1',
    logsBloom: `0x${'00'.repeat(256)}`,
    type: '0x2',
    contractAddress: null,
  };
  const log = (topics, data) => ({
    address: token,
    topics,
    data,
    blockHash: base.blockHash,
    blockNumber: '0x10',
    transactionHash: hash,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  });
  const transaction = {
    hash,
    from: tipper,
    to: token,
    value: '0x0',
    input: `0x${'00'.repeat(4)}${parentBinding.slice(2)}`,
    nonce: '0x0',
    blockHash: base.blockHash,
    blockNumber: '0x10',
    transactionIndex: '0x0',
    gas: '0x1',
    gasPrice: '0x1',
    type: '0x2',
    chainId: '0xaa36a7',
    v: '0x0',
    r: '0x1',
    s: '0x1',
    maxFeePerGas: '0x1',
    maxPriorityFeePerGas: '0x1',
    accessList: [],
    yParity: '0x0',
  };
  const tip = { chainId: 11155111, txHash: hash, type: 'erc20', token, from: tipper, to: recipient, amount: 100n, fees: [] };
  const uint = (number) => `0x${number.toString(16).padStart(64, '0')}`;
  const transfer = (amount, to = recipient, from = tipper) => log([topic, pad(from), pad(to)], uint(amount));
  const check = (chain, record) => checkTipOnChain(chain.url, record, [tipper], [recipient], parentBinding);
  const passed = { mined: true, succeeded: true, sentByTipper: true, hasBinding: true, matchesTip: true };

  const failing = await startChain({ receiptError: Error('rate limited'), transaction });
  await assert.rejects(check(failing, tip), /rate limited|HTTP|error/i);
  await failing.close();

  // an ERC-721 Transfer of the same contract comes first and has no value to read
  const nftFirst = await startChain({ receipt: { ...base, logs: [log([topic, pad(tipper), pad(recipient), uint(1)], '0x'), transfer(100)] }, transaction });
  assert.deepEqual(await check(nftFirst, tip), { tip: passed, fees: [] });
  // the amount is the event's own, not at least it: a record that names another amount is not this payment
  assert.equal((await check(nftFirst, { ...tip, amount: 99n })).tip.matchesTip, false);
  // a fee named in the tip's transaction needs an event of its own: the tip's event does not pay it
  const fee = { recipient: feeTo, txHash: hash, amount: 10n, token };
  const unpaid = await check(nftFirst, { ...tip, fees: [fee] });
  assert.equal(unpaid.tip.matchesTip, true);
  assert.deepEqual(unpaid.fees, [{ ...passed, matchesTip: false, recipient: feeTo }]);
  assert.equal((await check(nftFirst, { ...tip, fees: [{ ...fee, recipient: recipient, amount: 100n }] })).fees[0].matchesTip, false);
  await nftFirst.close();

  // a batch: the tip's transfer, then a fee to an address and a burned fee to the zero address, each its own event
  const batch = await startChain({ receipt: { ...base, logs: [transfer(100), transfer(10, feeTo), transfer(10, zeroAddress)] }, transaction });
  const burned = { recipient: zeroAddress, txHash: hash, amount: 10n, token };
  const batched = await check(batch, { ...tip, fees: [fee, burned] });
  assert.deepEqual(batched.tip, passed);
  assert.deepEqual(batched.fees, [
    { ...passed, recipient: feeTo },
    { ...passed, recipient: zeroAddress },
  ]);
  // a fee's amount is the event's own too, and it is paid in the token the record names
  assert.equal((await check(batch, { ...tip, fees: [{ ...fee, amount: 9n }] })).fees[0].matchesTip, false);
  assert.equal((await check(batch, { ...tip, fees: [{ ...fee, token: feeTo }] })).fees[0].matchesTip, false);
  // a fee without a token is a native send of its own, never part of the tip's transaction
  assert.equal((await check(batch, { ...tip, fees: [{ recipient: feeTo, txHash: hash, amount: 0n }] })).fees[0].matchesTip, false);
  // a chain whose head can't be read leaves the depth unknown, and the check itself stands
  assert.equal(batched.confirmations, undefined);
  await batch.close();

  // The tip comes first in a shared transaction. Two transfers to the tipped author: the record must name
  // the first, or a small tip with a large fee to the same author could be shown as a large tip.
  const twoTransfers = await startChain({ receipt: { ...base, logs: [transfer(10), transfer(100)] }, transaction });
  assert.equal((await check(twoTransfers, tip)).tip.matchesTip, false);
  assert.equal((await check(twoTransfers, { ...tip, amount: 10n })).tip.matchesTip, true);
  await twoTransfers.close();
  // a transfer from someone else, or to someone else, is not the tip
  const strangers = await startChain({ receipt: { ...base, logs: [transfer(100, recipient, feeTo), transfer(100, feeTo)] }, transaction });
  assert.equal((await check(strangers, tip)).tip.matchesTip, false);
  await strangers.close();

  // a native tip and its native fee are two direct sends, each with the binding as its data
  const nativeTransaction = (requested) => ({
    ...transaction,
    hash: requested,
    to: requested === hash ? recipient : feeTo,
    value: requested === hash ? '0x64' : '0xa',
    input: parentBinding,
    blockNumber: requested === hash ? '0x10' : '0x14',
  });
  const nativeReceipt = (requested) => ({ ...base, transactionHash: requested, blockNumber: requested === hash ? '0x10' : '0x14', logs: [] });
  const native = await startChain({ receipt: nativeReceipt, transaction: nativeTransaction, head: 27 });
  const nativeTip = { ...tip, type: 'native', token: undefined, fees: [{ recipient: feeTo, txHash: feeHash, amount: 10n }] };
  const nativeResult = await check(native, nativeTip);
  assert.deepEqual(nativeResult.tip, passed);
  assert.deepEqual(nativeResult.fees, [{ ...passed, recipient: feeTo }]);
  // the depth is the shallowest transaction's: the fee is in block 20, so with the head at 27 it is 8
  assert.equal(nativeResult.confirmations, 8);
  assert.equal((await check(native, { ...nativeTip, amount: 99n })).tip.matchesTip, false);
  assert.equal((await check(native, { ...nativeTip, fees: [{ ...nativeTip.fees[0], amount: 9n }] })).fees[0].matchesTip, false);
  // a native fee named in the tip's own transaction is not a payment of its own
  assert.equal((await check(native, { ...nativeTip, fees: [{ recipient: recipient, txHash: hash, amount: 100n }] })).fees[0].matchesTip, false);
  await native.close();

  // an NFT is matched by its token id as a number: one the record writes with leading zeros is the same token
  const nftChain = await startChain({ receipt: { ...base, logs: [log([topic, pad(tipper), pad(recipient), uint(7)], '0x')] }, transaction });
  const nftTip = { ...tip, type: 'erc721', amount: undefined, tokenId: '007' };
  assert.equal((await check(nftChain, nftTip)).tip.matchesTip, true);
  assert.equal((await check(nftChain, { ...nftTip, tokenId: '7' })).tip.matchesTip, true);
  assert.equal((await check(nftChain, { ...nftTip, tokenId: '8' })).tip.matchesTip, false);
  await nftChain.close();

  // the transaction is in block 16: with the head at 27 it is 12 blocks deep, its own block counted
  const deep = await startChain({ receipt: { ...base, logs: [transfer(100)] }, transaction, head: 27 });
  assert.equal((await check(deep, tip)).confirmations, 12);
  await deep.close();
  const unmined = await startChain({ transaction, head: 27 });
  const missing = await check(unmined, { ...tip, fees: [fee] });
  assert.equal(missing.tip.mined, false);
  assert.deepEqual(missing.fees, [{ mined: false, succeeded: false, sentByTipper: false, hasBinding: false, matchesTip: false, recipient: feeTo }]);
  assert.equal(missing.confirmations, undefined);
  await unmined.close();
});

test('an ERC-20 fee to the zero address is paid with burn(uint256), and a tip never is', async () => {
  const chain = await startChain();
  try {
    const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    const options = { rpcUrl: chain.url, privateKey: `0x${'02'.repeat(32)}`, amountOrTokenId: 5n, parentBinding, nonce: 0 };
    const erc20 = { chainId: 11155111, type: 'erc20', address: usdc.toLowerCase() };
    const data = async (token, to) => parseTransaction((await signTransfer({ ...options, token, to })).raw).data;
    // burn(uint256), its one argument, then the binding with nothing after it
    assert.equal(await data(erc20, zeroAddress), `0x42966c68${(5).toString(16).padStart(64, '0')}${parentBinding.slice(2)}`);
    // any other recipient is a plain transfer
    assert.ok((await data(erc20, feeRecipient)).startsWith('0xa9059cbb'));
    // the chain's coin is sent to the zero address as it is to any other: a direct send whose data is the binding
    const native = parseTransaction((await signTransfer({ ...options, token: { chainId: 11155111, type: 'native' }, to: zeroAddress })).raw);
    assert.equal(native.data, parentBinding);
    assert.equal(native.to.toLowerCase(), zeroAddress);
    // burn returns nothing, and its simulation does not read a result
    assert.equal((await simulateTransfer({ ...options, token: erc20, to: zeroAddress })).gas, 0x6000n);
  } finally {
    await chain.close();
  }
});

test('a transfer is signed with the gas fees its cost was checked at, when they are handed over', async () => {
  const chain = await startChain();
  try {
    const options = {
      rpcUrl: chain.url,
      privateKey: `0x${'02'.repeat(32)}`,
      token: { chainId: 11155111, type: 'native' },
      to: '0x5555555555555555555555555555555555555555',
      amountOrTokenId: 5n,
      parentBinding: getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG'),
      nonce: 0,
    };
    // the simulation reports the fees it counted with
    const { gasPrice, fees } = await simulateTransfer(options);
    assert.equal(fees.maxFeePerGas, gasPrice);
    // and a transfer signed with fees it is given uses those, whatever the RPC would say now
    const capped = parseTransaction((await signTransfer({ ...options, fees: { maxFeePerGas: 7n, maxPriorityFeePerGas: 3n } })).raw);
    assert.equal(capped.maxFeePerGas, 7n);
    assert.equal(capped.maxPriorityFeePerGas, 3n);
    const legacy = parseTransaction((await signTransfer({ ...options, fees: { gasPrice: 9n } })).raw);
    assert.equal(legacy.gasPrice, 9n);
  } finally {
    await chain.close();
  }
});

test('a mined transfer that delivered less than was sent, or nothing, is a failed one', async () => {
  const token = '0x3333333333333333333333333333333333333333';
  const sender = '0x1111111111111111111111111111111111111111';
  const to = '0x2222222222222222222222222222222222222222';
  const hash = `0x${'cd'.repeat(32)}`;
  const pad = (address) => `0x${'0'.repeat(24)}${address.slice(2)}`;
  const topic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const receiptWith = (logs, status = '0x1') => ({
    blockHash: `0x${'11'.repeat(32)}`,
    blockNumber: '0x10',
    transactionHash: hash,
    transactionIndex: '0x0',
    status,
    from: sender,
    to: token,
    cumulativeGasUsed: '0x1',
    gasUsed: '0x1',
    effectiveGasPrice: '0x1',
    logsBloom: `0x${'00'.repeat(256)}`,
    type: '0x2',
    contractAddress: null,
    logs: logs.map(([topics, data]) => ({
      address: token,
      topics,
      data,
      blockHash: `0x${'11'.repeat(32)}`,
      blockNumber: '0x10',
      transactionHash: hash,
      transactionIndex: '0x0',
      logIndex: '0x0',
      removed: false,
    })),
  });
  const transfer = (amount, receiver = to) => [[topic, pad(sender), pad(receiver)], `0x${amount.toString(16).padStart(64, '0')}`];
  const wait = async (receipt, expected = { token, to, amount: 100n }) => {
    const chain = await startChain({ receipt, head: 16 });
    try {
      return await waitForTransaction(chain.url, hash, expected);
    } finally {
      await chain.close();
    }
  };
  await wait(receiptWith([transfer(100)]));
  // paying more than was owed is allowed
  await wait(receiptWith([transfer(101)]));
  // a burned fee is the token's Transfer to the zero address
  await wait(receiptWith([transfer(100, zeroAddress)]), { token, to: zeroAddress, amount: 100n });
  // a token that takes a cut on transfers delivers less, and sending again would do the same
  await assert.rejects(wait(receiptWith([transfer(90)])), /moved 90 base units .* short of the 100 sent/);
  // a token that returns false instead of reverting, a transfer to someone else, and an NFT-shaped event
  await assert.rejects(wait(receiptWith([])), /moved nothing/);
  await assert.rejects(wait(receiptWith([transfer(100, sender)])), /moved nothing/);
  await assert.rejects(wait(receiptWith([[[topic, pad(sender), pad(to), `0x${'01'.padStart(64, '0')}`], '0x']])), /moved nothing/);
  await assert.rejects(wait(receiptWith([transfer(100)], '0x0')), /reverted/);
  // without an expected transfer, as for the chain's coin, a successful receipt is enough
  const chain = await startChain({ receipt: receiptWith([]), head: 16 });
  await waitForTransaction(chain.url, hash);
  await chain.close();
});

test('a tip and its token fees are signed as one transaction the wallet sends to itself, the tip first', async () => {
  const chain = await startChain();
  try {
    const privateKey = `0x${'02'.repeat(32)}`;
    const wallet = privateKeyToAccount(privateKey).address;
    const parentBinding = getParentBindingSuffix('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG');
    const erc20 = { chainId: 11155111, type: 'erc20', address: usdc.toLowerCase() };
    const recipient = '0x5555555555555555555555555555555555555555';
    const transfers = [
      { token: erc20, to: recipient, amountOrTokenId: 100n },
      { token: erc20, to: feeRecipient, amountOrTokenId: 3n },
      { token: erc20, to: zeroAddress, amountOrTokenId: 2n },
    ];
    const options = { rpcUrl: chain.url, chainId: 11155111, privateKey, transfers, parentBinding, nonce: 7 };
    // a wallet with no code yet: the transaction carries the authorization that delegates it to the batch contract
    const first = await signBatch({ ...options, delegate: true });
    assert.deepEqual(chain.sent, []);
    assert.equal(first.hash, keccak256(first.raw));
    const parsed = parseTransaction(first.raw);
    assert.equal(parsed.type, 'eip7702');
    assert.equal(parsed.to.toLowerCase(), wallet.toLowerCase());
    assert.equal(parsed.nonce, 7);
    assert.equal(parsed.chainId, 11155111);
    assert.equal(parsed.authorizationList.length, 1);
    assert.equal(parsed.authorizationList[0].address.toLowerCase(), batchImplementation.toLowerCase());
    // the sender's nonce is counted up before the authorization is read, so it names the one after the transaction's
    assert.equal(parsed.authorizationList[0].nonce, 8);
    assert.equal(parsed.authorizationList[0].chainId, 11155111);
    // its gas is the estimate made with a delegation that is valid now, and a tenth on top: the RPC is never
    // left to estimate with the authorization the transaction carries, which is not valid until its turn
    assert.equal(parsed.gas, (0x6000n * 11n) / 10n);
    // executeBatch, with the binding at the very end of the outer input and nowhere inside it
    const data = parsed.data.toLowerCase();
    assert.ok(data.startsWith('0x34fcd5be'));
    assert.ok(data.endsWith(parentBinding.slice(2)));
    assert.equal(data.split(parentBinding.slice(2)).length, 2);
    // the tip's transfer comes first, then the fee, then the burn of the fee to the zero address
    const tipCall = data.indexOf(`a9059cbb${recipient.slice(2).padStart(64, '0')}`);
    const feeCall = data.indexOf(`a9059cbb${feeRecipient.slice(2).padStart(64, '0')}`);
    const burnCall = data.indexOf(`42966c68${(2).toString(16).padStart(64, '0')}`);
    assert.ok(tipCall > 0 && tipCall < feeCall && feeCall < burnCall);
    // a wallet that is delegated already sends an ordinary transaction to itself
    const later = parseTransaction((await signBatch({ ...options, delegate: false })).raw);
    assert.equal(later.type, 'eip1559');
    assert.equal(later.authorizationList, undefined);
    // A transaction that carries the wallet's authorization puts a delegation on its way, and a node then
    // takes one transaction in flight from the wallet: they are sent one at a time, without asking the chain.
    assert.equal(await sendsOneAtATime('http://127.0.0.1:1', wallet, [first.raw]), true);
    // the first batch uses two nonces, its own and the authorization's, and a later one uses one
    assert.equal(getNonceAfter(first.raw), 9);
    const oldBatch = { chainId: 11155111, txRaw: first.raw };
    assert.deepEqual(await getTipsSharingNonces({ chainId: 11155111, senderAddress: wallet }, [oldBatch]), [oldBatch]);
    assert.equal(getNonceAfter((await signBatch({ ...options, delegate: false })).raw), 8);
    assert.equal(later.data.toLowerCase(), data);
    // coin moved by an inner call is no tip and no fee under tipping/v1
    await assert.rejects(
      signBatch({ ...options, delegate: false, transfers: [{ token: { chainId: 11155111, type: 'native' }, to: recipient, amountOrTokenId: 1n }] }),
      /native coin cannot be part of a batch/,
    );
  } finally {
    await chain.close();
  }
});

test('a batch is said to be one transaction, and only several transactions are said to be sent one at a time', () => {
  // a token tip with both of its fees in one batch: nothing else is sent
  assert.equal(getMiningStatus({ what: 'tip', position: 1, total: 1, batchedFees: 2 }), 'waiting for the tip and its fees to be mined, in one transaction...');
  assert.equal(getMiningStatus({ what: 'tip', position: 1, total: 1, batchedFees: 1 }), 'waiting for the tip and its fee to be mined, in one transaction...');
  // a tip that owes no fee, from a wallet that is delegated
  assert.equal(getMiningStatus({ what: 'tip', position: 1, total: 1, batchedFees: 0 }), 'waiting for the tip to be mined...');
  // a native tip with two fees is three transactions, each mined before the next
  assert.match(
    getMiningStatus({ what: 'fee', position: 1, total: 3, batchedFees: 0 }),
    /^waiting for the fee to be mined \(transaction 1 of 3\): .* each of its transactions is mined before the next is sent/,
  );
  assert.match(getMiningStatus({ what: 'tip', position: 3, total: 3, batchedFees: 0 }), /^waiting for the tip to be mined \(transaction 3 of 3\)/);
  // an NFT tip with a native fee in front of a batch that carries its token fee
  assert.match(getMiningStatus({ what: 'tip', position: 2, total: 2, batchedFees: 1 }), /^waiting for the tip and its fee to be mined \(transaction 2 of 2\)/);
});

test('no tip is offered where the community would reject its reply or never show it', () => {
  const comment = { cid: 'QmComment', signature: { publicKey: 'theirs' } };
  const post = { cid: 'QmPost', signature: { publicKey: 'theirs' } };
  const now = 1800000000;
  const offer = { comment, post, community: {}, authorAddress: 'me.bso', signerPublicKey: 'mine' };
  assert.equal(getTipOfferBlock(offer), undefined);
  // a post is tipped as its own thread's post
  assert.equal(getTipOfferBlock({ ...offer, comment: post }), undefined);
  assert.match(getTipOfferBlock({ ...offer, comment: undefined }), /not loaded/);
  assert.match(getTipOfferBlock({ ...offer, post: undefined }), /post of this thread is not loaded/);
  assert.match(getTipOfferBlock({ ...offer, signerPublicKey: 'theirs' }), /your own comment/);
  for (const flag of [{ removed: true }, { deleted: true }, { pendingApproval: true }, { approved: false }]) {
    assert.match(getTipOfferBlock({ ...offer, comment: { ...comment, ...flag } }), /^the comment .* reject the tip reply$/, JSON.stringify(flag));
    assert.match(getTipOfferBlock({ ...offer, post: { ...post, ...flag } }), /^the post .* reject the tip reply$/, JSON.stringify(flag));
  }
  // approved is only a reason when it is false
  assert.equal(getTipOfferBlock({ ...offer, comment: { ...comment, approved: true } }), undefined);
  assert.match(getTipOfferBlock({ ...offer, post: { ...post, archived: true } }), /archived/);
  // a ban counts until it ends
  assert.match(getTipOfferBlock({ ...offer, banExpiresAt: now + 1 }, now), /banned/);
  assert.equal(getTipOfferBlock({ ...offer, banExpiresAt: now - 1 }, now), undefined);
  // a locked post takes replies from its moderators only, and so does a community that replaces identities
  const roles = (role) => ({ roles: { 'me.bso': { role } } });
  assert.match(getTipOfferBlock({ ...offer, post: { ...post, locked: true } }), /locked/);
  assert.match(getTipOfferBlock({ ...offer, post: { ...post, locked: true }, community: { roles: { 'other.bso': { role: 'owner' } } } }), /locked/);
  const pseudonymous = { features: { pseudonymityMode: 'per-post' } };
  assert.match(getTipOfferBlock({ ...offer, community: pseudonymous }), /replaces author identities/);
  for (const role of ['owner', 'admin', 'moderator']) {
    assert.equal(getTipOfferBlock({ ...offer, post: { ...post, locked: true }, community: roles(role) }), undefined);
    assert.equal(getTipOfferBlock({ ...offer, community: { ...pseudonymous, ...roles(role) } }), undefined);
    // an archived post takes no reply from anyone
    assert.match(getTipOfferBlock({ ...offer, post: { ...post, archived: true }, community: roles(role) }), /archived/);
  }
  assert.match(getTipOfferBlock({ ...offer, community: { ...pseudonymous, ...roles('flair-mod') } }), /replaces author identities/);
});

test("an invalid proof among the user's own wallets is found before a tip, and one of another signature type is not one", async () => {
  const wallet = await createWallet(tipperPublicKey);
  const keyAddress = getKeyAddressFromPublicKey(tipperPublicKey);
  const copied = await createWallet(recipientPublicKey);
  assert.equal(getInvalidWalletKey({ eth: wallet }, keyAddress), undefined);
  assert.equal(getInvalidWalletKey({ eth: wallet, base: copied }, keyAddress), 'base');
  assert.equal(getInvalidWalletKey({ eth: wallet, sol: { ...wallet, signature: { ...wallet.signature, type: 'sol' } } }, keyAddress), undefined);
  assert.equal(getInvalidWalletKey(undefined, keyAddress), undefined);
  assert.equal(getInvalidWalletKey({}, keyAddress), undefined);
});

test('one payment backs one tip: replies whose tips name the same transaction are told apart from the rest', () => {
  const claim = (cid, { parentCid = 'QmParent', hash = txHash, fees } = {}) => ({
    cid,
    parentCid,
    tip: v1({ chainId: 1, txHash: hash, type: 'native', from: feeRecipient, to: nft, amount: '5', ...(fees && { fees }) }),
  });
  const upper = (hash) => hash.toUpperCase().replace('0X', '0x');
  const cids = (shared, cid) => shared.get(cid)?.map((reply) => reply.cid);
  // each reply gets every other reply that names the transaction, whatever the order and the case of the hash
  const replies = [claim('QmC'), claim('QmB', { hash: upper(txHash) }), claim('QmA')];
  const shared = getSharedTransactionClaims(replies);
  assert.deepEqual(cids(shared, 'QmC'), ['QmB', 'QmA']);
  assert.deepEqual(cids(shared, 'QmB'), ['QmC', 'QmA']);
  assert.deepEqual(cids(shared, 'QmA'), ['QmC', 'QmB']);
  // A fee's transaction counts as well: named as another record's tip, or as another record's fee. A reply
  // is listed once, however many transactions it shares.
  const otherHash = `0x${'c'.repeat(64)}`;
  const feeIn = (hash) => ({ [usdc.toLowerCase()]: { txHash: hash, amount: '1' } });
  const withFees = getSharedTransactionClaims([
    claim('QmA'),
    claim('QmB', { hash: feeTxHash, fees: feeIn(txHash) }),
    claim('QmC', { hash: otherHash, fees: feeIn(feeTxHash) }),
    claim('QmD', { hash: `0x${'d'.repeat(64)}`, fees: feeIn(feeTxHash) }),
  ]);
  assert.deepEqual(cids(withFees, 'QmA'), ['QmB']);
  assert.deepEqual(cids(withFees, 'QmB'), ['QmA', 'QmC', 'QmD']);
  assert.deepEqual(cids(withFees, 'QmC'), ['QmB', 'QmD']);
  // two fees of one record can share a transaction, with each other or with its tip
  const ownFees = { [usdc.toLowerCase()]: { txHash, amount: '1' }, [dai.toLowerCase()]: { txHash, amount: '1' } };
  assert.equal(getSharedTransactionClaims([claim('QmA', { fees: ownFees })]).size, 0);
  // another transaction, another chain, or a reply to another comment is its own tip
  const other = [
    claim('QmA'),
    claim('QmD', { hash: feeTxHash }),
    claim('QmE', { parentCid: 'QmOtherParent' }),
    { ...claim('QmF'), tip: { ...claim().tip, chainId: 10 } },
  ];
  assert.equal(getSharedTransactionClaims(other).size, 0);
  // replies without a tip, without a cid, missing ones, and one listed twice are skipped
  assert.equal(getSharedTransactionClaims([undefined, { cid: 'QmG', parentCid: 'QmParent' }, { ...claim('x'), cid: undefined }, claim('QmA'), claim('QmA')]).size, 0);
  assert.equal(getSharedTransactionClaims(undefined).size, 0);
  // many replies that name one transaction are grouped without a search per pair
  const many = getSharedTransactionClaims(Array.from({ length: 2000 }, (_, index) => claim(`Qm${index}`)));
  assert.equal(many.size, 2000);
  assert.equal(many.get('Qm0').length, 1999);

  // a reply whose live update carries another tip by now is no claim on this one
  assert.equal(sharesTransaction(claim('QmA'), claim('QmB', { hash: upper(txHash) })), true);
  assert.equal(sharesTransaction(claim('QmA'), claim('QmB', { hash: feeTxHash, fees: feeIn(txHash) })), true);
  assert.equal(sharesTransaction(claim('QmA'), claim('QmB', { hash: feeTxHash })), false);
  assert.equal(sharesTransaction(claim('QmA'), claim('QmB', { parentCid: 'QmOtherParent' })), false);
  assert.equal(sharesTransaction(claim('QmA'), { ...claim('QmB'), tip: { ...claim().tip, chainId: 10 } }), false);
  assert.equal(sharesTransaction(claim('QmA'), { cid: 'QmB', parentCid: 'QmParent' }), false);
  assert.equal(sharesTransaction(undefined, claim('QmB')), false);

  // a verified tip stops being one once another reply that names its transaction verifies too: both fail
  const tip = { chainId: 1, txHash };
  const verified = { status: 'verified', tip, resultKey: '0x1' };
  const failed = { status: 'failed', tip, resultKey: '0x2', error: 'the sender is not a wallet the tipper proved' };
  assert.deepEqual(rankTipVerification(verified, [verified]), { status: 'shared', tip, resultKey: '0x1' });
  // a copy of the transaction hash in a reply that does not verify takes nothing from the tip
  assert.equal(rankTipVerification(verified, [failed, undefined, { status: 'no-rpc', tip, resultKey: '0x3' }]), verified);
  assert.equal(rankTipVerification(verified, []), verified);
  // and a tip that does not verify itself keeps its own answer
  assert.equal(rankTipVerification(failed, [verified]), failed);
  assert.equal(rankTipVerification(undefined, [verified]), undefined);
});

test('a failure that is not final is asked of the chain again, with a wait that doubles up to five minutes', () => {
  const base = { status: 'failed', error: 'x', offline: {}, stored: false };
  const passed = { mined: true, succeeded: true, sentByTipper: true, hasBinding: true, matchesTip: true };
  // not mined yet, wrong in a shallow block, or an RPC that could not answer
  assert.equal(isRetryableTipFailure({ ...base, onChain: { tip: { ...passed, mined: false }, fees: [] } }), true);
  assert.equal(isRetryableTipFailure({ ...base, onChain: { tip: { ...passed, hasBinding: false }, fees: [] } }), true);
  assert.equal(isRetryableTipFailure({ ...base, rpcError: 'rate limited' }), true);
  // a stored failure is final, and a failed wallet proof is the same however often it is checked
  assert.equal(isRetryableTipFailure({ ...base, onChain: { tip: { ...passed, hasBinding: false }, fees: [] }, stored: true }), false);
  assert.equal(isRetryableTipFailure(base), false);
  assert.equal(isRetryableTipFailure({ status: 'verified' }), false);
  assert.equal(isRetryableTipFailure({ status: 'no-rpc' }), false);
  assert.equal(isRetryableTipFailure({ status: 'shared' }), false);
  assert.equal(isRetryableTipFailure(undefined), false);
  assert.deepEqual([0, 1, 2, 4, 5, 50].map(getTipRetryDelay), [15_000, 30_000, 60_000, 240_000, 300_000, 300_000]);
});

const fakeStorage = () => {
  const items = new Map();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
};

const passedOnChain = { mined: true, succeeded: true, sentByTipper: true, hasBinding: true, matchesTip: true };

test('what of an on-chain lookup is kept for good: a final pass or a final wrong fact, nothing that can still change', () => {
  assert.equal(finalityConfirmations, 12);
  const unmined = { mined: false, succeeded: false, sentByTipper: false, hasBinding: false, matchesTip: false };
  const fee = { ...passedOnChain, recipient: feeRecipient };
  assert.equal(getResultToStore({ tip: passedOnChain, fees: [] }, 12), true);
  assert.equal(getResultToStore({ tip: passedOnChain, fees: [fee] }, 12), true);
  // a shallow block can be reorganized away, and an unknown depth is not a deep one
  assert.equal(getResultToStore({ tip: passedOnChain, fees: [] }, 11), undefined);
  assert.equal(getResultToStore({ tip: passedOnChain, fees: [] }, undefined), undefined);
  // a transaction that is not mined yet may be mined later, the tip's or a fee's
  assert.equal(getResultToStore({ tip: unmined, fees: [] }, 12), undefined);
  assert.equal(getResultToStore({ tip: passedOnChain, fees: [{ ...unmined, recipient: feeRecipient }] }, 12), undefined);
  for (const fact of ['succeeded', 'sentByTipper', 'hasBinding', 'matchesTip']) {
    const wrong = { tip: { ...passedOnChain, [fact]: false }, fees: [] };
    assert.deepEqual(getResultToStore(wrong, 12), wrong);
    assert.equal(getResultToStore(wrong, 11), undefined);
    // a fee that is wrong for good fails the record for good too
    const wrongFee = { tip: passedOnChain, fees: [{ ...fee, [fact]: false }] };
    assert.deepEqual(getResultToStore(wrongFee, 12), wrongFee);
  }
});

test('a tip is shown after its wallet proofs and its transactions verify, and a final result is asked of the chain once', async () => {
  const tip = {
    chainId: 11155111,
    txHash: `0x${'CD'.repeat(32)}`,
    type: 'erc20',
    token: usdc,
    from: '0x4444444444444444444444444444444444444444',
    to: feeRecipient,
    amount: 100n,
    fees: [],
  };
  const check = { tip, isReplyToParent: true, differentAuthors: true, senderProven: true, receiverProven: true };
  const rpcUrl = 'https://rpc.example/v2/secret-api-key';
  const input = { check, replyCid: 'QmReply', parentCid: 'QmParent', rpcUrl };
  const key = getTipResultKey(tip, 'QmReply', 'QmParent');
  // the same tip whatever the case of its hex, and another one when the community rewrites it
  assert.equal(getTipResultKey({ ...tip, txHash: tip.txHash.toLowerCase(), from: tip.from.toUpperCase().replace('0X', '0x') }, 'QmReply', 'QmParent'), key);
  assert.notEqual(getTipResultKey({ ...tip, amount: 101n }, 'QmReply', 'QmParent'), key);
  assert.notEqual(getTipResultKey({ ...tip, to: nft }, 'QmReply', 'QmParent'), key);
  assert.notEqual(getTipResultKey(tip, 'QmOtherReply', 'QmParent'), key);
  assert.notEqual(getTipResultKey(tip, 'QmReply', 'QmOtherParent'), key);
  // the fees are part of the record: a result found for one fee says nothing about another
  const paidFee = { recipient: nft, txHash: feeTxHash, amount: 5n, token: usdc };
  const feeKey = getTipResultKey({ ...tip, fees: [paidFee] }, 'QmReply', 'QmParent');
  assert.notEqual(feeKey, key);
  assert.notEqual(getTipResultKey({ ...tip, fees: [{ ...paidFee, amount: 6n }] }, 'QmReply', 'QmParent'), feeKey);
  assert.notEqual(getTipResultKey({ ...tip, fees: [{ ...paidFee, txHash }] }, 'QmReply', 'QmParent'), feeKey);

  let calls = 0;
  const chain = (result) => async (url, looked) => {
    calls += 1;
    assert.equal(url, rpcUrl);
    assert.deepEqual(looked, tip);
    if (result instanceof Error) {
      throw result;
    }
    return { fees: [], ...result };
  };
  const neverAsked = () => assert.fail('the chain was asked');

  // wallet proofs that do not verify: the chain is not asked, and nothing is stored
  let storage = fakeStorage();
  const unproven = await verifyCheckedTip(
    { ...input, check: { ...check, senderProven: false }, offlineError: 'the sender is not a wallet the tipper proved' },
    neverAsked,
    storage,
  );
  assert.equal(unproven.status, 'failed');
  assert.equal(unproven.error, 'the sender is not a wallet the tipper proved');
  assert.equal(unproven.onChain, undefined);
  assert.equal(storage.items.size, 0);

  // no RPC for the chain: the tip is neither shown nor failed
  assert.deepEqual(await verifyCheckedTip({ ...input, rpcUrl: undefined }, neverAsked, storage), { status: 'no-rpc', tip, resultKey: key });

  // a pass in a shallow block is shown, and asked again next time
  assert.equal((await verifyCheckedTip(input, chain({ tip: passedOnChain, confirmations: 3 }), storage)).status, 'verified');
  assert.equal(storage.items.size, 0);
  assert.equal((await verifyCheckedTip(input, chain({ tip: passedOnChain }), storage)).status, 'verified');
  assert.equal(storage.items.size, 0);
  assert.equal(calls, 2);

  // a final pass is stored, and from then on the chain is not asked, even without an RPC
  assert.equal((await verifyCheckedTip(input, chain({ tip: passedOnChain, confirmations: 12 }), storage)).status, 'verified');
  assert.deepEqual(JSON.parse(storage.items.get(verifiedTipsStorageKey)), { [key]: true });
  assert.equal((await verifyCheckedTip({ ...input, rpcUrl: undefined }, neverAsked, storage)).status, 'verified');
  // the wallet proofs are still checked before a stored pass is trusted
  assert.equal((await verifyCheckedTip({ ...input, offlineError: 'the receiver is not a wallet the tipped author proved' }, neverAsked, storage)).status, 'failed');

  // A record is chain-verified only with every fee it names: the fees are looked up with the tip, and one
  // that is not found, or does not carry what the record says, fails the tip.
  storage = fakeStorage();
  const withFee = { ...tip, fees: [paidFee] };
  const feeChain = (fee) => async (url, looked) => {
    assert.deepEqual(looked, withFee);
    return { tip: passedOnChain, fees: [{ ...passedOnChain, ...fee, recipient: nft }], confirmations: 12 };
  };
  const feeInput = { ...input, check: { ...check, tip: withFee } };
  const feeNotMined = await verifyCheckedTip(feeInput, feeChain({ mined: false }), storage);
  assert.equal(feeNotMined.status, 'failed');
  assert.equal(feeNotMined.error, `the fee to ${nft} transaction was not found on this chain`);
  // it may still be mined, so it is asked again and not stored
  assert.equal(feeNotMined.stored, false);
  assert.equal(isRetryableTipFailure(feeNotMined), true);
  assert.equal(storage.items.size, 0);
  const feeWrong = await verifyCheckedTip(feeInput, feeChain({ matchesTip: false }), storage);
  assert.match(feeWrong.error, /^the fee to 0x2222.* does not carry the transfer the record names/);
  assert.equal(feeWrong.stored, true);
  assert.equal((await verifyCheckedTip(feeInput, feeChain({}), fakeStorage())).status, 'verified');

  // a transaction that is not found may still be mined: failed for now, and not stored
  storage = fakeStorage();
  const notMined = await verifyCheckedTip(input, chain({ tip: { ...passedOnChain, mined: false } }), storage);
  assert.equal(notMined.status, 'failed');
  assert.match(notMined.error, /not found/);
  assert.equal(notMined.stored, false);
  assert.equal(storage.items.size, 0);

  // a wrong fact in a shallow block is failed and asked again; in a final block it is stored with what the chain said
  const wrong = { ...passedOnChain, sentByTipper: false };
  assert.equal((await verifyCheckedTip(input, chain({ tip: wrong, confirmations: 2 }), storage)).stored, false);
  assert.equal(storage.items.size, 0);
  const failed = await verifyCheckedTip(input, chain({ tip: { ...wrong, extra: [0] }, confirmations: 40 }), storage);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /not sent by a wallet the tipper proved/);
  assert.equal(failed.stored, true);
  assert.deepEqual(JSON.parse(storage.items.get(verifiedTipsStorageKey)), { [key]: { tip: wrong, fees: [] } });
  const again = await verifyCheckedTip({ ...input, rpcUrl: undefined }, neverAsked, storage);
  assert.deepEqual(
    { status: again.status, error: again.error, onChain: again.onChain, stored: again.stored },
    { status: 'failed', error: failed.error, onChain: { tip: wrong, fees: [] }, stored: true },
  );

  // a recheck forgets the stored failure, and the chain is asked again
  writeStoredTipResult(key, undefined, storage);
  assert.deepEqual(readStoredTipResults(storage), {});
  assert.equal((await verifyCheckedTip(input, chain({ tip: passedOnChain, confirmations: 40 }), storage)).status, 'verified');
  assert.deepEqual(readStoredTipResults(storage), { [key]: true });

  // an RPC that could not answer says nothing about the tip, and its url is not repeated
  storage = fakeStorage();
  const unreachable = await verifyCheckedTip(input, chain(Error(`HTTP request failed.\nURL: ${rpcUrl}\nDetails: rate limited`)), storage);
  assert.equal(unreachable.status, 'failed');
  assert.equal(unreachable.error, 'could not check the chain: HTTP request failed.');
  assert.equal(unreachable.stored, false);
  assert.equal(storage.items.size, 0);
  const report = getTipErrorReport(unreachable);
  assert.doesNotMatch(report, /secret-api-key/);
  assert.match(report, /rate limited/);
  assert.deepEqual(JSON.parse(getTipErrorReport(failed)), {
    error: failed.error,
    tip: { chainId: tip.chainId, txHash: tip.txHash, type: 'erc20', token: usdc, from: tip.from, to: tip.to, amount: '100', fees: [] },
    checks: { isReplyToParent: true, differentAuthors: true, senderProven: true, receiverProven: true, ...wrong, fees: [] },
    storedResult: true,
  });
  assert.deepEqual(JSON.parse(getTipErrorReport(feeWrong)).tip.fees, [{ recipient: nft, txHash: feeTxHash, amount: '5', token: usdc }]);

  // results another tab stored are kept, and entries that are not results are dropped: one in the shape
  // from before BSIP-24, which said nothing of the fees, among them
  storage = fakeStorage();
  storage.setItem(verifiedTipsStorageKey, JSON.stringify({ other: true, junk: 'yes', half: { tip: { mined: true }, fees: [] }, old: passedOnChain }));
  assert.deepEqual(readStoredTipResults(storage), { other: true });
  writeStoredTipResult(key, true, storage);
  assert.deepEqual(JSON.parse(storage.items.get(verifiedTipsStorageKey)), { other: true, [key]: true });
  storage.setItem(verifiedTipsStorageKey, 'not json');
  assert.deepEqual(readStoredTipResults(storage), {});
});

test("another tab replacing a failed fee clears this tab's failed-fee state", () => {
  const flow = {
    pendingTips: { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn1' }] } },
    mined: { parent: false },
    feeFailed: { parent: true },
  };
  // the other tab sent a fee again, so "resend fee" here would pay it a third time
  const replaced = getFlowAfterStorageChange(flow, { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn2' }] } });
  assert.equal(replaced.feeFailed.parent, false);
  // the fees are the same ones: the failure still stands
  assert.equal(getFlowAfterStorageChange(flow, { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn1' }] } }).feeFailed.parent, true);
  // the tip is gone from storage
  assert.equal(getFlowAfterStorageChange(flow, {}).feeFailed.parent, false);
  // a failed tip that another tab replaced did not fail: the new one's nonces may still be waited for
  const failedFlow = { ...flow, tipFailed: { parent: true } };
  assert.equal(getFlowAfterStorageChange(failedFlow, { parent: { txHash: 'other', fees: [{ txHash: 'fee1' }, { txHash: 'burn1' }] } }).tipFailed.parent, false);
  assert.equal(getFlowAfterStorageChange(failedFlow, { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn1' }] } }).tipFailed.parent, true);
  // "mined" is of every transaction of the tip: with a fee replaced, the new one was not seen mined here
  const minedFlow = { ...flow, mined: { parent: true }, feeFailed: { parent: false } };
  assert.equal(getFlowAfterStorageChange(minedFlow, { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn2' }] } }).mined.parent, false);
  assert.equal(getFlowAfterStorageChange(minedFlow, { parent: { txHash: 'tip', fees: [{ txHash: 'fee1' }, { txHash: 'burn1' }] } }).mined.parent, true);
});

test('each pending tip is stored under its own key, and a record the storage would not delete is not cleared from memory', () => {
  const record = { txHash: 'tip' };
  const items = new Map();
  const storage = { setItem: (key, value) => items.set(key, value), removeItem: (key) => items.delete(key) };
  // saving one comment's tip writes that comment's entry and no other
  items.set('tip:other', 'untouched');
  const saved = writePendingTip(storage, 'tip:', {}, { other: { txHash: 'x' } }, 'parent', record);
  assert.deepEqual(saved, { pendingTips: { other: { txHash: 'x' }, parent: record }, saved: true });
  assert.deepEqual(
    [...items],
    [
      ['tip:other', 'untouched'],
      ['tip:parent', JSON.stringify(record)],
    ],
  );
  // clearing it removes that entry alone
  const cleared = writePendingTip(storage, 'tip:', saved.pendingTips, saved.pendingTips, 'parent', undefined);
  assert.deepEqual(cleared, { pendingTips: { other: { txHash: 'x' } }, saved: true });
  assert.deepEqual([...items], [['tip:other', 'untouched']]);

  const refusing = {
    setItem() {
      throw Error('QuotaExceededError');
    },
    removeItem() {
      throw Error('SecurityError');
    },
  };
  const kept = writePendingTip(refusing, 'tip:', { parent: record }, { parent: record }, 'parent', undefined);
  assert.equal(kept.saved, false);
  // the stored record comes back on reload, so the screen must still show it
  assert.deepEqual(kept.pendingTips, { parent: record });
  // a tip that could not be saved is not held either
  assert.deepEqual(writePendingTip(refusing, 'tip:', {}, {}, 'parent', record).pendingTips, {});
});

test('a tip is not forgotten while a later tip of the same wallet waits behind its nonces', () => {
  // signed at nonces 4 and 5 and not mined, with another tip signed at 6 and 7
  assert.match(getDiscardBlock([4, 5], [[6, 7]], false), /signed after this one/);
  assert.match(getDiscardBlock([5], [[3], [6]], false), /signed after this one/);
  // A nonce another saved tip holds as well was signed for twice, when one of the two never reached the RPC:
  // whichever is mined there fills it, and nothing waits for this tip at that nonce.
  assert.equal(getDiscardBlock([5, 6], [[5, 6]], false), undefined);
  assert.equal(getDiscardBlock([4], [[4, 5]], false), undefined);
  assert.equal(getDiscardBlock([4], [[4, 5], [6]], false), undefined);
  // A nonce only this tip holds, below one of a later tip: the send stopped after the first transaction was
  // taken, the next tip went on from there, and only this tip's signed copy can fill that nonce again.
  assert.match(getDiscardBlock([5, 6], [[6, 7]], false), /signed after this one/);
  assert.match(getDiscardBlock([5, 6], [[6]], false), /signed after this one/);
  // Settled: its nonces are used, and nothing waits for them. That is so for a tip that went through and
  // for one that was mined and reverted, or whose fee failed.
  assert.equal(getDiscardBlock([4, 5], [[6, 7]], true), undefined);
  // nothing signed yet, no other tip, or only earlier ones
  assert.equal(getDiscardBlock([], [[6]], false), undefined);
  assert.equal(getDiscardBlock([4, 5], [], false), undefined);
  assert.equal(getDiscardBlock([4, 5], [[2, 3]], false), undefined);
});

test('a token that would deliver less than is sent is refused before anything is sent', async () => {
  const privateKey = `0x${'02'.repeat(32)}`;
  const sender = privateKeyToAccount(privateKey).address;
  const to = '0x5555555555555555555555555555555555555555';
  const token = { chainId: 11155111, type: 'erc20', address: usdc.toLowerCase() };
  const pad = (address) => `0x${'0'.repeat(24)}${address.slice(2).toLowerCase()}`;
  const topic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const transferLog = (amount, receiver = to) => ({
    address: token.address,
    topics: [topic, pad(sender), pad(receiver)],
    data: `0x${amount.toString(16).padStart(64, '0')}`,
    blockHash: `0x${'11'.repeat(32)}`,
    blockNumber: '0x10',
    transactionHash: `0x${'cd'.repeat(32)}`,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: false,
  });
  const simulate = async (simulation, recipient = to) => {
    // the token's transfer() answers true
    const chain = await startChain({ simulation, callResult: 1 });
    try {
      return await simulateTransfer({ rpcUrl: chain.url, privateKey, token, to: recipient, amountOrTokenId: 100n, parentBinding: getParentBindingSuffix('QmParent') });
    } finally {
      await chain.close();
    }
  };
  const call = (logs, status = '0x1') => ({ status, returnData: '0x', gasUsed: '0x1', logs });
  // the full amount arrives: the transfer is priced as usual
  assert.equal((await simulate(call([transferLog(100)]))).gas, 0x6000n);
  // a cut of 10%: named with both amounts, and nothing is signed
  await assert.rejects(simulate(call([transferLog(90)])), /would deliver 90 base units of the 100 sent/);
  // where it can't be told, the transfer goes on and its receipt is checked after mining: an RPC without
  // eth_simulateV1, a simulated call that fails, and one that emits no transfer to the receiver
  assert.equal((await simulate(undefined)).gas, 0x6000n);
  assert.equal((await simulate(call([transferLog(90)], '0x0'))).gas, 0x6000n);
  assert.equal((await simulate(call([transferLog(90, sender)]))).gas, 0x6000n);
  // a burned fee is not a transfer to a receiver
  assert.equal((await simulate(call([transferLog(90, zeroAddress)]), zeroAddress)).gas, 0x6000n);
});

test('a wait for receipts that ended after another tab replaced the fee changes nothing', () => {
  const old = { txHash: 'tip', fees: [{ txHash: 'fee1' }] };
  const replaced = { txHash: 'tip', fees: [{ txHash: 'fee2' }] };
  // this tab's store holds the replacement, cleared of the failure the old fee had
  const flow = { pendingTips: { parent: replaced }, mined: { parent: false }, feeFailed: { parent: false } };
  // the old fee's wait ends: its failure is not the replacement's
  assert.equal(getFlowAfterSettle(flow, 'parent', old, 'fee-failed').feeFailed.parent, false);
  assert.equal(getFlowAfterSettle(flow, 'parent', old, 'mined').mined.parent, false);
  // the same tip does take the result
  assert.equal(getFlowAfterSettle({ ...flow, pendingTips: { parent: old } }, 'parent', old, 'fee-failed').feeFailed.parent, true);
  assert.equal(isSameTip(old, replaced), false);
  assert.equal(isSameTip(old, { ...old }), true);
  assert.equal(isSameTip(old, undefined), false);
  // a tip that owes no fee is the same tip by its own transaction
  assert.equal(isSameTip({ txHash: 'tip' }, { txHash: 'tip', fees: [] }), true);
});

test('a tip reply already published before a reload is not published again by itself', () => {
  // a fresh page: it published nothing yet, but the browser remembers the reply of this transaction
  assert.equal(shouldPublishClaim('0xaa', new Set(), ['0xaa']), false);
  // a transaction whose reply was never published
  assert.equal(shouldPublishClaim('0xbb', new Set(), ['0xaa']), true);
  assert.equal(shouldPublishClaim('0xbb', new Set(), []), true);
  // this page published it already
  assert.equal(shouldPublishClaim('0xbb', new Set(['0xbb']), []), false);
});

test('the reason an ERC-20 amount can not be typed names a missing RPC url, not a wait', () => {
  const token = { type: 'erc20', chainId: 8453 };
  // no RPC for the chain: waiting never helps
  assert.match(getDecimalsInputIssue(token, undefined, undefined), /no RPC url for chain id 8453/);
  // an RPC that did not answer: a retry can help
  assert.match(getDecimalsInputIssue(token, 'https://rpc.example', undefined), /try again/);
  // nothing in the way
  assert.equal(getDecimalsInputIssue(token, undefined, 6), undefined);
  assert.equal(getDecimalsInputIssue(token, 'https://rpc.example', 6), undefined);
  assert.equal(getDecimalsInputIssue({ type: 'native', chainId: 1 }, undefined, undefined), undefined);
  assert.equal(getDecimalsInputIssue({ type: 'erc721', chainId: 1 }, undefined, undefined), undefined);
});

test('wallets on a comment that does not validate are unproven, and a comment is unproven until a validator is registered', async () => {
  const author = await createAuthor(recipientPublicKey);
  const comment = { cid: 'carrier', author: author.author, signature: author.signature };
  assert.deepEqual(await getProvenWalletAddresses(comment), [author.address]);
  assert.equal((await getTipRecipient(comment)).address, author.address);

  const validated = [];
  setCommentValidator(async (party) => {
    validated.push(party.cid);
    return party.cid === 'forged' ? 'the comment signature is invalid' : undefined;
  });
  const forged = { ...comment, cid: 'forged' };
  assert.deepEqual(await getProvenWalletAddresses(forged), []);
  assert.equal((await getTipRecipient(forged)).address, undefined);
  assert.deepEqual(await getProvenWalletAddresses({ ...comment, cid: 'genuine' }), [author.address]);
  // the account's own party is no loaded comment: it has no cid and is not validated
  validated.length = 0;
  assert.deepEqual(await getProvenWalletAddresses({ author: author.author, signature: author.signature }), [author.address]);
  assert.deepEqual(validated, []);

  setCommentValidator(undefined);
  assert.deepEqual(await getProvenWalletAddresses(comment), []);
  assert.equal((await getTipRecipient(comment)).address, undefined);
  setCommentValidator(async () => undefined);
});

test('what tipping reads off a comment must be what its signed records say', () => {
  const wallets = { eth: { address: '0x1', timestamp: 1, signature: { signature: '0x2', type: 'eip191' } } };
  const raw = {
    comment: { author: { wallets }, signature: { publicKey: 'key' }, parentCid: 'parent' },
    commentUpdate: { tip: { txHash: '0xabc' }, signature: { signedPropertyNames: ['cid', 'tip'] } },
  };
  const party = { cid: 'reply', parentCid: 'parent', author: { wallets }, signature: { publicKey: 'key' }, tip: { txHash: '0xabc' }, raw };
  assert.equal(getSignedRecordMismatch(party), undefined);
  assert.equal(getSignedRecordMismatch({ ...party, tip: undefined }), undefined);
  // rewrapped as a reply to another comment, with other wallets or another key
  assert.match(getSignedRecordMismatch({ ...party, parentCid: 'other' }), /signed record/);
  assert.match(getSignedRecordMismatch({ ...party, author: { wallets: {} } }), /signed record/);
  assert.match(getSignedRecordMismatch({ ...party, signature: { publicKey: 'other' } }), /signed record/);
  // a fabricated tip, and a tip the community's signature does not cover
  assert.match(getSignedRecordMismatch({ ...party, tip: { txHash: '0xdef' } }), /signed update/);
  assert.match(
    getSignedRecordMismatch({ ...party, raw: { ...raw, commentUpdate: { ...raw.commentUpdate, signature: { signedPropertyNames: ['cid'] } } } }),
    /signed update/,
  );
  assert.match(getSignedRecordMismatch({ ...party, raw: undefined }), /signed record/);
});
