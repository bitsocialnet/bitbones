// Pure logic for the tipping/v1 contract and the author wallet proof. No React, no network, and no
// relative imports, so scripts/__tests__/tipping.node-test.mjs can import this file directly.
import memoize from 'memoizee';
import { concatHex, formatUnits, isAddress, keccak256, parseUnits, stringToHex, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address, Hash, Hex } from 'viem';
import type { Account, Community } from '@bitsocial/bitsocial-react-hooks';
import {
  AUTHOR_WALLET_PROOF_CLOCK_ALLOWANCE_SECONDS,
  deriveEthPrivateKey,
  getWalletMessageToSign,
  verifyAuthorWallet,
} from '@bitsocial/bitsocial-react-hooks/author-wallet-proof';

// ---------------------------------------------------------------------------------------------
// author wallet proof
// ---------------------------------------------------------------------------------------------

// The author wallet proof is BSIP-22, and the hooks library implements it: the exact string a wallet
// signs (getWalletMessageToSign) and the check of an entry (verifyAuthorWallet). authorPublicKey is the
// key address of the author's signing key (12D3KooW...), never the runtime author.address, which is the
// author's name when they have one and follows the name when it is repointed.
export { getWalletMessageToSign };

export const walletSignatureType = 'eip191';

const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const base58Encode = (bytes: Uint8Array): string => {
  let value = 0n;
  for (const byte of bytes) {
    value = value * 256n + BigInt(byte);
  }
  let encoded = '';
  while (value > 0n) {
    encoded = base58Alphabet[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) {
      break;
    }
    encoded = `1${encoded}`;
  }
  return encoded;
};

const base64ToBytes = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

// The key address of an ed25519 public key, as signature.publicKey carries it (base64, 32 bytes):
// the libp2p PeerId, an identity multihash of the protobuf-encoded key, in base58.
export const getKeyAddressFromPublicKey = (publicKeyBase64: string): string | undefined => {
  let publicKey: Uint8Array;
  try {
    publicKey = base64ToBytes(publicKeyBase64);
  } catch {
    return undefined;
  }
  if (publicKey.length !== 32) {
    return undefined;
  }
  // 0x00 identity multihash, 0x24 length, then protobuf { type: ed25519 (0x08 0x01), data (0x12 0x20) }
  return base58Encode(Uint8Array.from([0x00, 0x24, 0x08, 0x01, 0x12, 0x20, ...publicKey]));
};

export interface InAppWallet {
  privateKey: Hex;
  address: Address;
  legacy: boolean;
}

// The same account seed can have a different wallet after rotation.
const walletForKey = memoize(
  (seed: string, legacy: boolean): InAppWallet | undefined => {
    try {
      const privateKey = legacy ? toHex(base64ToBytes(seed)) : deriveEthPrivateKey(seed);
      if (privateKey.length !== 66) return undefined;
      return { privateKey, address: privateKeyToAccount(privateKey).address, legacy };
    } catch {
      return undefined;
    }
  },
  { max: 2 },
);

export const getInAppWallet = (account: Account | undefined): InAppWallet | undefined => {
  const seed: unknown = account?.signer?.privateKey;
  if (typeof seed !== 'string' || !seed) return undefined;
  // Only hooks' migration can opt an account into the old wallet. A linked evm proof
  // can outlive explicit rotation, even when an external wallet later replaces eth.
  return walletForKey(seed, account?.ethWalletDerivation === 'legacy' && account.signerSeedExposed === true);
};

// Tips saved before sender addresses were recorded always used the legacy wallet.
export const isPendingTipSender = (wallet: InAppWallet, senderAddress?: string): boolean =>
  senderAddress === undefined ? wallet.legacy : typeof senderAddress === 'string' && wallet.address.toLowerCase() === senderAddress.toLowerCase();

export interface WalletProof {
  address: string;
  timestamp: number;
  signature: { signature: string; type: string };
}

// a proof may be dated this far ahead of the verifier's clock, and no further. Fixed, not a setting.
export const walletTimestampAllowanceSeconds = AUTHOR_WALLET_PROOF_CLOCK_ALLOWANCE_SECONDS;

// the order of the secp256k1 curve, and its lower half: a signature's s must not exceed the half
const secp256k1Order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const secp256k1HalfOrder = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

// r || s || v, 65 bytes
const walletSignaturePattern = /^0x[0-9a-fA-F]{130}$/;

// The one encoding a stored proof may have: v of 27 or 28 and s in the lower half of the curve
// order. Signers differ: some return v as 0 or 1, and a few return the high s form. Both are the
// same signature written another way, so they are rewritten here before a proof is stored.
// undefined when the value is not a 65 byte signature at all.
export const normalizeWalletSignature = (signature: string): Hex | undefined => {
  if (!walletSignaturePattern.test(signature)) {
    return undefined;
  }
  const r = signature.substring(2, 66);
  let s = BigInt(`0x${signature.substring(66, 130)}`);
  let v = Number.parseInt(signature.substring(130), 16);
  if (v === 0 || v === 1) {
    v += 27;
  }
  if (v !== 27 && v !== 28) {
    return undefined;
  }
  if (s > secp256k1HalfOrder) {
    // the high s twin recovers the same address with the other v
    s = secp256k1Order - s;
    v = v === 27 ? 28 : 27;
  }
  return `0x${r}${s.toString(16).padStart(64, '0')}${v.toString(16)}`;
};

export type WalletProofOutcome = 'valid' | 'invalid' | 'unknown';

export interface WalletProofResult {
  outcome: WalletProofOutcome;
  // why the entry is not valid; undefined when it is
  reason?: string;
}

// The three outcomes of BSIP-22, offline and synchronous: one hash and one public key recovery, by
// the hooks library. valid is the only outcome that makes an entry a wallet to show as the author's,
// count, or send funds to. invalid is a malformed or failing eip191 entry. unknown is another
// signature type: unproven, not wrong.
export const verifyWalletProof = (wallet: unknown, authorPublicKey: string | undefined, nowSeconds?: number): WalletProofResult => {
  if (!authorPublicKey) {
    return { outcome: 'invalid', reason: 'the author has no public key' };
  }
  const result = verifyAuthorWallet(wallet, authorPublicKey, { nowSeconds });
  // the hooks give no reason for unknown; this client shows one next to every entry that is not valid
  return result.outcome === 'unknown' ? { outcome: 'unknown', reason: `the wallet signature type is not ${walletSignatureType}` } : result;
};

// undefined when the entry is a valid proof, otherwise why it is not (invalid and unknown alike)
export const getWalletProofError = (wallet: unknown, authorPublicKey: string | undefined, nowSeconds?: number): string | undefined => {
  const { outcome, reason } = verifyWalletProof(wallet, authorPublicKey, nowSeconds);
  return outcome === 'valid' ? undefined : (reason ?? 'not a valid wallet proof');
};

// ---------------------------------------------------------------------------------------------
// parent binding
// ---------------------------------------------------------------------------------------------

export const parentBindingSuffixBytes = 65;

// The 65 bytes every transaction a tip claim names must end with: an ERC-8021 schema 2 suffix whose
// one metadata entry m["bso-tip"] holds keccak256 of the parent comment's cid, as written in the
// reply's parentCid. A plain transfer names no comment, so this is what ties a payment to one.
export const getParentBindingSuffix = (parentCid: string): Hex =>
  concatHex(['0xa1616da167', stringToHex('bso-tip'), '0x5820', keccak256(stringToHex(parentCid)), '0x002e02', `0x${'8021'.repeat(8)}`]);

// whether a transaction's input ends with the binding of that parent, with nothing after it
export const hasParentBinding = (input: string, parentCid: string): boolean => input.toLowerCase().endsWith(getParentBindingSuffix(parentCid).substring(2));

// ---------------------------------------------------------------------------------------------
// addresses
// ---------------------------------------------------------------------------------------------

const addressPattern = /^0x[0-9a-fA-F]{40}$/;

// An address written in an object of the contract (the token list, the claim, the tip record), in
// lowercase, or undefined when it is not one: all lowercase is valid, and one with letters in both
// cases must carry its EIP-55 checksum. Never a name. Addresses are compared without regard to
// letter case, so everything read here is brought to lowercase once.
export const parseContractAddress = (value: unknown): Address | undefined =>
  typeof value === 'string' && addressPattern.test(value) && isAddress(value) ? (value.toLowerCase() as Address) : undefined;

export const zeroAddress = '0x0000000000000000000000000000000000000000';

// The two addresses a payment to which cannot be recovered. A fee is described as burned only when
// its recipient is one of them: nothing else in a record shows who controls an address.
const burnAddresses: readonly string[] = [zeroAddress, '0x000000000000000000000000000000000000dead'];
export const isBurnAddress = (address: string): boolean => burnAddresses.includes(address.toLowerCase());

// ---------------------------------------------------------------------------------------------
// tipping/v1 public options
// ---------------------------------------------------------------------------------------------

export const tokensOptionName = 'tipping/v1/tokens';
export const minConfirmationsOptionName = 'tipping/v1/minConfirmations';

// a list is at most this long, and an entry, a claim and a record name at most this many fees
const maxTokens = 64;
const maxFees = 2;

export type TipTokenType = 'native' | 'erc20' | 'erc721';

// What one recipient is owed on every tip in a token: a percentage of the tip, or a flat amount. `token`
// is set only on an erc721 entry, whose flat fee is then paid in that ERC-20, and in the chain's coin
// without it. A fungible entry's fee is always paid in the entry's own token.
export type TipFee = { recipient: Address } & ({ percent: string } | { amount: bigint; token?: Address });

// A chain is identified by its numeric chain id and nothing else. Tickers are free-form labels that
// two implementations can map to different networks; a chain id is what an RPC reports and what a
// transaction is signed for.
const isChainId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export interface TipToken {
  chainId: number;
  type: TipTokenType;
  // the token contract, in lowercase; undefined for native
  address?: Address;
  minAmount?: bigint;
  // every fee a tip in this token owes, each to its own recipient: none, one or two
  fees: TipFee[];
}

export interface TippingConfig {
  tokens: TipToken[];
  // the position of the tipping challenge in community.challenges: the key its pre-answer goes under
  challengeIndex: number;
  // the confirmations a claimed transaction needs, by chain id. A chain id that is not named needs 1.
  minConfirmations: Record<number, number>;
  // the loaded community, whose signature the comments of its tips are validated against
  community?: Community;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every((key) => keys.includes(key));

const parseBaseUnits = (value: unknown): bigint | undefined => (typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : undefined);

// at most 4 decimal places, greater than 0 and at most 100, as the contract says
const percentPattern = /^\d+(\.\d{1,4})?$/;

// a percentage as a count of ten-thousandths of a percent: '2.5' is 25000n
const getPercentCount = (percent: string): bigint => {
  const [whole, fraction = ''] = percent.split('.');
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
};

const isPercent = (percent: unknown): percent is string =>
  typeof percent === 'string' && percentPattern.test(percent) && getPercentCount(percent) > 0n && getPercentCount(percent) <= 1_000_000n;

// one member of an entry's `fees`: exactly `percent`, exactly `amount`, or `amount` and `token` on an NFT
const parseFee = (recipient: Address, fee: unknown, type: TipTokenType): TipFee | undefined => {
  if (!isPlainObject(fee) || !hasOnlyKeys(fee, ['percent', 'amount', 'token'])) {
    return undefined;
  }
  const { percent, amount, token } = fee;
  // one fee kind per recipient, so the amount owed is unambiguous
  if ((percent === undefined) === (amount === undefined)) {
    return undefined;
  }
  if (percent !== undefined) {
    // an NFT can't be split, and a percentage is paid in the tipped token
    return type !== 'erc721' && token === undefined && isPercent(percent) ? { recipient, percent } : undefined;
  }
  const flat = parseBaseUnits(amount);
  if (flat === undefined || flat <= 0n) {
    return undefined;
  }
  if (token === undefined) {
    return { recipient, amount: flat };
  }
  const feeToken = type === 'erc721' ? parseContractAddress(token) : undefined;
  return feeToken ? { recipient, amount: flat, token: feeToken } : undefined;
};

// An object keyed by address, as [lowercase address, value] pairs in the order written. undefined when
// a key is not an address, when two keys are the same address in two letter cases, or when it has no
// member or more than `maxFees`: the token list, the claim and the tip record all key fees this way.
const parseAddressKeyed = (value: unknown): [Address, unknown][] | undefined => {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (!entries.length || entries.length > maxFees) {
    return undefined;
  }
  const parsed: [Address, unknown][] = [];
  for (const [key, member] of entries) {
    const address = parseContractAddress(key);
    if (!address || parsed.some(([other]) => other === address)) {
      return undefined;
    }
    parsed.push([address, member]);
  }
  return parsed;
};

const parseFees = (fees: unknown, type: TipTokenType): TipFee[] | undefined => {
  if (fees === undefined) {
    return [];
  }
  const parsed = parseAddressKeyed(fees)?.map(([recipient, fee]) => parseFee(recipient, fee, type));
  return parsed?.every((fee) => fee !== undefined) ? parsed : undefined;
};

const parseToken = (entry: unknown): TipToken | undefined => {
  // an entry with a member the contract does not list, such as chainTicker or the single `fee` of the
  // shape before BSIP-24, is not one this client can read
  if (!isPlainObject(entry) || !hasOnlyKeys(entry, ['chainId', 'type', 'address', 'minAmount', 'fees'])) {
    return undefined;
  }
  const { chainId, type, address, minAmount, fees } = entry;
  // a positive integer JSON number: an entry without one names no chain, and can't be tipped
  if (!isChainId(chainId)) {
    return undefined;
  }
  if (type !== 'native' && type !== 'erc20' && type !== 'erc721') {
    return undefined;
  }
  const tokenAddress = parseContractAddress(address);
  if (type === 'native' ? address !== undefined : !tokenAddress) {
    return undefined;
  }
  const parsedMinAmount = minAmount === undefined ? undefined : parseBaseUnits(minAmount);
  // an NFT tip has no amount to compare
  if (minAmount !== undefined && (parsedMinAmount === undefined || type === 'erc721')) {
    return undefined;
  }
  const parsedFees = parseFees(fees, type);
  if (!parsedFees) {
    return undefined;
  }
  return { chainId, type, address: tokenAddress, minAmount: parsedMinAmount, fees: parsedFees };
};

// The token list of tipping/v1/tokens, or undefined when the text is not a valid one. One entry that
// can't be read, or one token listed twice, makes the whole list invalid: the community applies the
// list as a whole, so a client that tipped the entries it could read would be guessing at the rest.
export const parseTipTokens = (text: unknown): TipToken[] | undefined => {
  if (typeof text !== 'string') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length > maxTokens) {
    return undefined;
  }
  const tokens: TipToken[] = [];
  for (const entry of parsed) {
    const token = parseToken(entry);
    // a token appears once: one chain's coin, or one contract on a chain, whatever type an entry gives it
    const isSameToken = (other: TipToken) =>
      other.chainId === token?.chainId && other.address === token.address && (token.address !== undefined || other.type === 'native');
    if (!token || tokens.some(isSameToken)) {
      return undefined;
    }
    tokens.push(token);
  }
  return tokens;
};

// The confirmations of tipping/v1/minConfirmations by chain id, or undefined when the option is present
// and not valid: the community then accepts no tips. Every key is a chain id of the token list, written
// as a decimal string, and every value a positive integer.
export const parseMinConfirmations = (text: unknown, tokens: TipToken[]): Record<number, number> | undefined => {
  if (text === undefined) {
    return {};
  }
  if (typeof text !== 'string') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed)) {
    return undefined;
  }
  const minConfirmations: Record<number, number> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const chainId = Number(key);
    if (!/^[1-9]\d*$/.test(key) || !tokens.some((token) => token.chainId === chainId) || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      return undefined;
    }
    minConfirmations[chainId] = value;
  }
  return minConfirmations;
};

interface CommunityLike {
  challenges?: unknown;
}

// A community accepts tips when its tipping challenge publishes a tipping/v1/tokens list this client
// can read. The tipping challenge is the first challenge that has the key, whatever its value: the
// record does not say which package produced the options, and this never asks. Anything unreadable
// means no tipping, never a throw: a malformed option must cost the tip button, not the community
// view. A later challenge is never read in its place.
// Undefined as well when the challenge has `exclude` items. A challenge does not run for an author
// its exclude matches, so that author's tip would be paid and never recorded.
export const getTippingConfig = (community: CommunityLike | undefined): TippingConfig | undefined => {
  const challenges = community?.challenges;
  if (!Array.isArray(challenges)) {
    return undefined;
  }
  const challengeIndex = challenges.findIndex(
    (challenge: unknown) => isPlainObject(challenge) && isPlainObject(challenge.publicOptions) && tokensOptionName in challenge.publicOptions,
  );
  if (challengeIndex === -1) {
    return undefined;
  }
  const { publicOptions, exclude } = challenges[challengeIndex] as { publicOptions: Record<string, unknown>; exclude?: unknown };
  if (exclude !== undefined && (!Array.isArray(exclude) || exclude.length > 0)) {
    return undefined;
  }
  const tokens = parseTipTokens(publicOptions[tokensOptionName]);
  if (!tokens?.length) {
    return undefined;
  }
  const minConfirmations = parseMinConfirmations(publicOptions[minConfirmationsOptionName], tokens);
  if (!minConfirmations) {
    return undefined;
  }
  return { tokens, challengeIndex, minConfirmations };
};

// identifies a token across the config, a tip and the totals
export const getTokenKey = (token: { chainId: number; type: string; address?: string }): string => `${token.chainId}:${token.type}:${token.address?.toLowerCase() ?? ''}`;

// ---------------------------------------------------------------------------------------------
// fees
// ---------------------------------------------------------------------------------------------

export interface OwedFee {
  // the address the fee is paid to, in lowercase
  recipient: Address;
  // the ERC-20 the fee is paid in; undefined when it is paid in the chain's native coin
  token?: Address;
  // The least the community accepts. A percentage rounds down, so this can be 0, and a tip for which
  // a fee comes to 0 is rejected: see getTipAmountError.
  amount: bigint;
}

// The fees a tip of `amount` owes under its token entry, one per recipient, each paid on top of the tip
// and computed from the tip alone, with integers. A tip owes every one of them. `amount` is not read
// for an NFT, whose fees are flat.
export const getOwedFees = (token: TipToken, amount: bigint): OwedFee[] =>
  token.fees.map((fee) => {
    if ('percent' in fee) {
      return { recipient: fee.recipient, token: token.address, amount: (amount * getPercentCount(fee.percent)) / 1_000_000n };
    }
    // a flat fee on an NFT is paid in the ERC-20 it names, or in the chain's coin when it names none
    return { recipient: fee.recipient, token: token.type === 'erc721' ? fee.token : token.address, amount: fee.amount };
  });

// ---------------------------------------------------------------------------------------------
// amounts
// ---------------------------------------------------------------------------------------------

// '1.5' with 6 decimals -> 1500000n. undefined for anything that is not a positive decimal number
// with at most that many decimals.
export const parseTokenAmount = (value: string, decimals: number): bigint | undefined => {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed) || (trimmed.split('.')[1]?.length ?? 0) > decimals) {
    return undefined;
  }
  try {
    const amount = parseUnits(trimmed, decimals);
    return amount > 0n ? amount : undefined;
  } catch {
    return undefined;
  }
};

export const formatTokenAmount = (amount: bigint, decimals: number): string => formatUnits(amount, decimals);

// why a tip of this size cannot be sent, or undefined
export const getTipAmountError = (token: TipToken, amount: bigint | undefined): string | undefined => {
  if (amount === undefined || amount <= 0n) {
    return 'invalid amount';
  }
  if (token.minAmount !== undefined && amount < token.minAmount) {
    return 'below the minimum tip';
  }
  // such a tip reaches its recipient and can never be accepted: the community rejects it
  if (getOwedFees(token, amount).some((fee) => fee.amount <= 0n)) {
    return 'the tip is too small: one of its fees comes to 0, and the community rejects such a tip';
  }
  return undefined;
};

// ---------------------------------------------------------------------------------------------
// the claim a tipper publishes, and the tip a community writes
// ---------------------------------------------------------------------------------------------

const txHashPattern = /^0x[0-9a-fA-F]{64}$/;

// a transaction hash in lowercase, which is how hashes are compared, or undefined
const parseTxHash = (value: unknown): Hash | undefined => (typeof value === 'string' && txHashPattern.test(value) ? (value.toLowerCase() as Hash) : undefined);

export interface TipClaim {
  chainId: number;
  txHash: Hash;
  // From the recipient of every fee the tip owes to the transaction that carries that fee. Left out when
  // the tip owes none. A fee whose recipient is not a key is not paid: the community looks nowhere else.
  feeTxHashes?: Record<Address, Hash>;
}

// The claim of a tip whose transactions are `txHash` and, for each fee it owes, the one `feeTxHashes`
// gives for the fee's recipient. Addresses and hashes are written in lowercase.
export const buildTipClaim = (chainId: number, txHash: string, feeTxHashes: Record<string, string> = {}): TipClaim => {
  if (!isChainId(chainId)) {
    throw Error('tip claim chain id is not a positive integer');
  }
  const tipTxHash = parseTxHash(txHash);
  if (!tipTxHash) {
    throw Error('tip claim tx hash is not a transaction hash');
  }
  const fees = Object.entries(feeTxHashes);
  if (!fees.length) {
    return { chainId, txHash: tipTxHash };
  }
  if (fees.length > maxFees) {
    throw Error(`tip claim names ${fees.length} fee transactions, the most a tip owes is ${maxFees}`);
  }
  const claimed: Record<Address, Hash> = {};
  for (const [key, value] of fees) {
    const recipient = parseContractAddress(key);
    const feeTxHash = parseTxHash(value);
    if (!recipient || recipient in claimed) {
      throw Error('tip claim fee recipient is not an address, or is named twice');
    }
    if (!feeTxHash) {
      throw Error('tip claim fee tx hash is not a transaction hash');
    }
    claimed[recipient] = feeTxHash;
  }
  return { chainId, txHash: tipTxHash, feeTxHashes: claimed };
};

// How the claim rides on the published reply: as the pre-answer of the tipping challenge. pkc-js
// (0.0.152 and later) takes pre-answers as a record keyed by challenge index, as a decimal string,
// and challenge answers are strings, so the claim travels as JSON text. The claim is not part of the
// signed comment.
export const getTipClaimPublishOptions = (claim: TipClaim, challengeIndex: number): { challengeRequest: { challengeAnswers: Record<string, string> } } => ({
  challengeRequest: { challengeAnswers: { [String(challengeIndex)]: JSON.stringify(claim) } },
});

// the tip record: what the tipping challenge writes to commentUpdate.tip once it has accepted a claim
export interface Tip {
  chainId: number;
  // in lowercase, as hashes are compared
  txHash: string;
  type: TipTokenType;
  // the token contract; undefined for native
  token?: string;
  from: string;
  to: string;
  // base units, for native and erc20
  amount?: bigint;
  // for erc721
  tokenId?: string;
  // every fee the tip owed and paid, each to its own recipient: none, one or two
  fees: TipFeePaid[];
}

// the contract, with its version, whose rules a tip was accepted under. A record that names another
// one, or none, can't be checked by this client.
export const tippingContract = 'tipping/v1';

export interface TipFeePaid {
  // the address the fee was paid to, in lowercase
  recipient: string;
  // the transaction that carries it, which can be the tip's own
  txHash: string;
  amount: bigint;
  // the ERC-20 the fee was paid in; undefined for the chain's coin
  token?: string;
}

interface CommentLike {
  tip?: unknown;
  parentCid?: unknown;
}

const parseFeePaid = (recipient: Address, fee: unknown): TipFeePaid | undefined => {
  if (!isPlainObject(fee) || !hasOnlyKeys(fee, ['token', 'amount', 'txHash'])) {
    return undefined;
  }
  const txHash = parseTxHash(fee.txHash);
  const amount = parseBaseUnits(fee.amount);
  const token = parseContractAddress(fee.token);
  if (!txHash || amount === undefined || (fee.token !== undefined && !token)) {
    return undefined;
  }
  return { recipient, txHash, amount, ...(token && { token }) };
};

const tipRecordKeys = ['contract', 'chainId', 'txHash', 'type', 'token', 'from', 'to', 'amount', 'tokenId', 'fees'];

// The tip record on a comment, or undefined when it has none or the record does not have the members
// and formats of tipping/v1. Such a record is one this client cannot check, so it is not a tip here:
// one that names another contract or none, that carries the single `fee` of the shape before BSIP-24
// or any other member, whose addresses are not valid, or one of whose fees went to the address the
// tip was paid to, which a community never accepts.
export const getTip = (comment: CommentLike | undefined): Tip | undefined => {
  const tip = comment?.tip;
  if (!isPlainObject(tip) || !hasOnlyKeys(tip, tipRecordKeys)) {
    return undefined;
  }
  const { contract, chainId, type, token, from, to, amount, tokenId, fees } = tip;
  const txHash = parseTxHash(tip.txHash);
  const fromAddress = parseContractAddress(from);
  const toAddress = parseContractAddress(to);
  if (contract !== tippingContract || !isChainId(chainId) || !txHash || !fromAddress || !toAddress) {
    return undefined;
  }
  if (type !== 'native' && type !== 'erc20' && type !== 'erc721') {
    return undefined;
  }
  if (type === 'native' ? token !== undefined : !parseContractAddress(token)) {
    return undefined;
  }
  let paid: TipFeePaid[] = [];
  if (fees !== undefined) {
    const parsed = parseAddressKeyed(fees)?.map(([recipient, fee]) => parseFeePaid(recipient, fee));
    if (!parsed?.every((fee) => fee !== undefined) || parsed.some((fee) => fee.recipient === toAddress)) {
      return undefined;
    }
    paid = parsed;
  }
  // the addresses stay as the community wrote them, and are compared without regard to letter case
  const tipType: TipTokenType = type;
  const base = { chainId, txHash, type: tipType, token: token as string | undefined, from: from as string, to: to as string, fees: paid };
  // exactly one of amount and tokenId
  if (type === 'erc721') {
    return typeof tokenId === 'string' && /^\d+$/.test(tokenId) && amount === undefined ? { ...base, tokenId } : undefined;
  }
  const parsedAmount = parseBaseUnits(amount);
  return parsedAmount === undefined || tokenId !== undefined ? undefined : { ...base, amount: parsedAmount };
};

// Every transaction a tip record names, the tip's and each fee's, as one key per chain id and hash
export const getTipTransactionKeys = (tip: Tip): string[] => [
  ...new Set([tip.txHash, ...tip.fees.map((fee) => fee.txHash)].map((hash) => `${tip.chainId}\n${hash.toLowerCase()}`)),
];

export interface TipTotal {
  chainId: number;
  type: TipTokenType;
  token?: string;
  // summed base units for native and erc20; undefined for erc721
  amount?: bigint;
  // how many tips went into this total
  count: number;
}

// One total per token on a chain, of what reached recipients: a fee is not added to it.
export const sumTips = (tips: Tip[]): TipTotal[] => {
  const totals = new Map<string, TipTotal>();
  for (const tip of tips) {
    const key = getTokenKey({ chainId: tip.chainId, type: tip.type, address: tip.token });
    const total = totals.get(key) ?? { chainId: tip.chainId, type: tip.type, token: tip.token, amount: tip.type === 'erc721' ? undefined : 0n, count: 0 };
    total.count += 1;
    if (tip.amount !== undefined && total.amount !== undefined) {
      total.amount += tip.amount;
    }
    totals.set(key, total);
  }
  return [...totals.values()];
};

// ---------------------------------------------------------------------------------------------
// verifying a tip before it is shown
// ---------------------------------------------------------------------------------------------

interface TipParty {
  cid?: unknown;
  parentCid?: unknown;
  tip?: unknown;
  author?: { wallets?: unknown };
  signature?: { publicKey?: unknown };
  // the signed records of a loaded comment, which the comment validator checks
  raw?: unknown;
}

// Why a loaded comment is not the signed record it claims to be, or undefined when it is. Wallet proofs
// name the key that signed the comment carrying them, so they mean nothing on a comment whose own
// signature is not checked: pkc-js checks one when it fetches it, but not when `validatePages` is off.
// The check lives in src/lib/tipping-comment.ts, which registers itself here. A comment is unproven until
// one is registered, and the account's own party, which is no loaded comment and has no cid, needs none.
export type CommentValidator = (party: TipParty, community?: Community) => Promise<string | undefined>;
let commentValidator: CommentValidator | undefined;
export const setCommentValidator = (validator: CommentValidator | undefined) => {
  commentValidator = validator;
  commentValidations.clear();
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// Why what tipping reads off a comment is not what its signed records say, or undefined when it is. The
// signatures of raw.comment and raw.commentUpdate are verified elsewhere: a wrapper around a valid
// record can still carry other wallets, another parent or another tip. The wallets, the key and the
// parent must be the author's, and a tip the one the community signed into its update.
export const getSignedRecordMismatch = (party: TipParty): string | undefined => {
  const raw = party.raw as
    | {
        comment?: { author?: { wallets?: unknown }; signature?: { publicKey?: unknown }; parentCid?: unknown };
        commentUpdate?: { tip?: unknown; signature?: { signedPropertyNames?: unknown } };
      }
    | undefined;
  const signed = raw?.comment;
  if (!sameJson(signed?.author?.wallets, party.author?.wallets) || signed?.signature?.publicKey !== party.signature?.publicKey || signed?.parentCid !== party.parentCid) {
    return 'the comment does not match its signed record';
  }
  if (party.tip !== undefined) {
    const signedPropertyNames = raw?.commentUpdate?.signature?.signedPropertyNames;
    if (!sameJson(raw?.commentUpdate?.tip, party.tip) || !Array.isArray(signedPropertyNames) || !signedPropertyNames.includes('tip')) {
      return "the tip is not the one in the community's signed update";
    }
  }
  return undefined;
};

const commentValidations = new Map<string, Promise<string | undefined>>();

const getRawUpdateSignature = (party: TipParty): unknown => {
  const raw = party.raw as { commentUpdate?: { signature?: { signature?: unknown } } } | undefined;
  return raw?.commentUpdate?.signature?.signature;
};

// kept per comment and update, as validating hashes the record and verifies two signatures
export const getPartyValidationError = (party: TipParty | undefined, community?: Community): Promise<string | undefined> => {
  if (typeof party?.cid !== 'string') {
    return Promise.resolve(undefined);
  }
  if (!commentValidator) {
    return Promise.resolve('the comment is not validated');
  }
  const key = JSON.stringify([
    party.cid,
    getRawUpdateSignature(party),
    party.author?.wallets,
    party.signature?.publicKey,
    party.parentCid,
    party.tip,
    community?.publicKey,
    community?.name,
    community?.signature?.publicKey,
  ]);
  const known = commentValidations.get(key);
  if (known) {
    return known;
  }
  if (commentValidations.size >= 2000) {
    commentValidations.clear();
  }
  const validation = commentValidator(party, community).catch((error: unknown) => (error instanceof Error ? error.message : 'the comment could not be validated'));
  commentValidations.set(key, validation);
  return validation;
};

export const getPartyKeyAddress = (party: TipParty | undefined): string | undefined =>
  typeof party?.signature?.publicKey === 'string' ? getKeyAddressFromPublicKey(party.signature.publicKey) : undefined;

// The addresses a publication's author has proven, in ascending order of their author.wallets key.
// Every entry whose proof verifies counts, whatever its key: the key is a label the author chose,
// and the proof shows control of the address on every chain where the same key controls it.
export const getProvenWalletAddresses = async (party: TipParty | undefined, nowSeconds?: number, community?: Community): Promise<string[]> => {
  const wallets = party?.author?.wallets;
  const keyAddress = getPartyKeyAddress(party);
  if (!wallets || typeof wallets !== 'object' || !keyAddress || (await getPartyValidationError(party, community))) {
    return [];
  }
  // code unit order, so every client sorts the same way
  const keys = Object.keys(wallets).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return keys.flatMap((key) => {
    const wallet = (wallets as Record<string, unknown>)[key];
    return getWalletProofError(wallet, keyAddress, nowSeconds) ? [] : [(wallet as WalletProof).address];
  });
};

export interface TipRecipient {
  // where the tip is sent; undefined when no wallet of the author qualifies, and then no tip is offered
  address?: string;
  // a wallet the author proved was left out because it receives a fee of the token entry
  feeRecipientLeftOut: boolean;
}

// Where a tip to this comment's author is sent: the author's `eth` entry if its proof verifies,
// otherwise the first proven entry by key in ascending order. Two kinds of entry are left out first,
// since the community rejects a tip to either: an address the tipper has proven too (`tipperAddresses`),
// and an address that receives a fee of the token entry (`feeRecipients`), where a tip and a fee to
// one address could not be told apart.
export const getTipRecipient = async (
  party: TipParty | undefined,
  { tipperAddresses = [], feeRecipients = [] }: { tipperAddresses?: string[]; feeRecipients?: string[] } = {},
  nowSeconds?: number,
  community?: Community,
): Promise<TipRecipient> => {
  const wallets = party?.author?.wallets;
  const keyAddress = getPartyKeyAddress(party);
  if (!isPlainObject(wallets) || !keyAddress || (await getPartyValidationError(party, community))) {
    return { feeRecipientLeftOut: false };
  }
  const getAddress = (key: string): string => (wallets[key] as WalletProof).address;
  // code unit order, so every client picks the same wallet
  const proven = Object.keys(wallets)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .filter((key) => !getWalletProofError(wallets[key], keyAddress, nowSeconds) && !includesAddress(tipperAddresses, getAddress(key)));
  const pick = (keys: string[]): string | undefined => (keys.includes('eth') ? 'eth' : keys[0]);
  const key = pick(proven.filter((candidate) => !includesAddress(feeRecipients, getAddress(candidate))));
  // Said only when the fee rule changed who is paid: the wallet that would have been chosen receives a fee.
  // A wallet that receives one and would not have been chosen anyway was not left out of anything.
  const feeRecipientLeftOut = pick(proven) !== key;
  return { address: key === undefined ? undefined : getAddress(key), feeRecipientLeftOut };
};

const includesAddress = (addresses: string[], address: string): boolean => addresses.some((proven) => proven.toLowerCase() === address.toLowerCase());

// What the offline check of a tip found out: the wallet check of tipping/v1. The check is all signature
// work on the two comments, no RPC call, and every part is reported so the reader can be shown which one
// failed. It shows that the two addresses belong to the two authors, and nothing about a payment.
export interface TipCheck {
  tip: Tip;
  // the reply is a reply to the tipped comment, which is loaded
  isReplyToParent: boolean;
  // the reply and the tipped comment are signed by different keys
  differentAuthors: boolean;
  // the tip's sender is an address the tipper has proven
  senderProven: boolean;
  // the tip's receiver is an address the tipped author has proven, and the tipper has not
  receiverProven: boolean;
}

// why a tip did not pass the wallet check, or undefined when it did
export const getTipCheckError = (check: TipCheck): string | undefined =>
  !check.isReplyToParent
    ? 'the tipped comment is not loaded, or this is not a reply to it'
    : !check.differentAuthors
      ? 'the tipper and the tipped author are the same key'
      : !check.senderProven
        ? 'the sender is not a wallet the tipper proved'
        : !check.receiverProven
          ? 'the receiver is not a wallet the tipped author proved, or the tipper proved it too'
          : undefined;

// The wallets a tip can be paid to: those the tipped author has proven and the tipper has not. An address
// both have proven is never a wallet of the recipient for that tip.
export const getTipRecipientWallets = (recipientAddresses: string[], tipperAddresses: string[]): string[] =>
  recipientAddresses.filter((address) => !includesAddress(tipperAddresses, address));

// Checks the tip a reply carries against the two comments it connects. Undefined when the reply has no
// tip record this client reads. Showing a tip presents its sender and receiver as wallets those authors
// control, and a community's acceptance can't stand in for the reader's own check: nothing in a
// comment says whether its community verified wallet proofs. So a tip is wallet-checked only when
// - the reply is a reply to the tipped comment, and the two are signed by different keys,
// - the tip's sender is an address the tipper has proven,
// - the tip's receiver is an address the tipped author has proven, and the tipper has not.
// All of it is offline. Whether the transaction exists is the community's word, not checked here.
export const checkTip = async (reply: TipParty | undefined, parent: TipParty | undefined, nowSeconds?: number, community?: Community): Promise<TipCheck | undefined> => {
  const tip = getTip(reply);
  if (!tip) {
    return undefined;
  }
  if (!parent || typeof parent.cid !== 'string' || reply?.parentCid !== parent.cid) {
    return { tip, isReplyToParent: false, differentAuthors: false, senderProven: false, receiverProven: false };
  }
  const [tipperAddresses, recipientAddresses] = await Promise.all([
    getProvenWalletAddresses(reply, nowSeconds, community),
    getProvenWalletAddresses(parent, nowSeconds, community),
  ]);
  const tipperKey = getPartyKeyAddress(reply);
  const recipientKey = getPartyKeyAddress(parent);
  return {
    tip,
    isReplyToParent: true,
    differentAuthors: Boolean(tipperKey && recipientKey && tipperKey !== recipientKey),
    senderProven: includesAddress(tipperAddresses, tip.from),
    receiverProven: includesAddress(getTipRecipientWallets(recipientAddresses, tipperAddresses), tip.to),
  };
};

// The tip a reply carries once it verifies, or undefined.
export const verifyTip = async (reply: TipParty | undefined, parent: TipParty | undefined, nowSeconds?: number, community?: Community): Promise<Tip | undefined> => {
  const check = await checkTip(reply, parent, nowSeconds, community);
  return check && !getTipCheckError(check) ? check.tip : undefined;
};

// everything verifyTip reads, so the same inputs give the same promise and changed ones a new check
export const getVerifiedTipKey = (reply: TipParty, parent: TipParty, community?: Community): string | undefined => {
  try {
    return JSON.stringify([
      reply.cid,
      reply.parentCid,
      reply.tip,
      reply.author?.wallets,
      reply.signature?.publicKey,
      getRawUpdateSignature(reply),
      parent.cid,
      parent.author?.wallets,
      parent.signature?.publicKey,
      getRawUpdateSignature(parent),
      community?.publicKey,
      community?.name,
      community?.signature?.publicKey,
    ]);
  } catch {
    return undefined;
  }
};

const cacheLimit = 2000;
const verifiedTips = new Map<string, Promise<Tip | undefined>>();
const verifiedTipTotals = new Map<string, Promise<TipTotal[]>>();
const tipChecks = new Map<string, Promise<TipCheck | undefined>>();
const noTip: Promise<Tip | undefined> = Promise.resolve(undefined);
const noCheck: Promise<TipCheck | undefined> = Promise.resolve(undefined);
const noTotals: Promise<TipTotal[]> = Promise.resolve([]);

const remember = <Value>(cache: Map<string, Value>, key: string, value: Value): Value => {
  if (cache.size >= cacheLimit) {
    cache.clear();
  }
  cache.set(key, value);
  return value;
};

// checkTip with the promise kept per input, so a component can read it with React's use()
export const getTipCheck = (reply: TipParty | undefined, parent: TipParty | undefined, community?: Community): Promise<TipCheck | undefined> => {
  const key = getTip(reply) && reply && parent ? getVerifiedTipKey(reply, parent, community) : undefined;
  if (!key) {
    return noCheck;
  }
  return tipChecks.get(key) ?? remember(tipChecks, key, checkTip(reply, parent, undefined, community));
};

// verifyTip with the promise kept per input
export const getVerifiedTip = (reply: TipParty | undefined, parent: TipParty | undefined, community?: Community): Promise<Tip | undefined> => {
  const key = getTip(reply) && reply && parent ? getVerifiedTipKey(reply, parent, community) : undefined;
  if (!key) {
    return noTip;
  }
  return (
    verifiedTips.get(key) ??
    remember(
      verifiedTips,
      key,
      getTipCheck(reply, parent, community).then((check) => (check && !getTipCheckError(check) ? check.tip : undefined)),
    )
  );
};

// the replies of a comment that carry something shaped like a tip, verified or not
export const getTipReplies = <Reply extends TipParty>(parent: TipParty | undefined, replies: (Reply | undefined)[] | undefined): Reply[] =>
  // flat reply sorts list a whole subtree, so keep only the replies to this comment
  typeof parent?.cid === 'string' ? (replies ?? []).flatMap((reply) => (reply && reply.parentCid === parent.cid && getTip(reply) ? [reply] : [])) : [];

interface TipClaimant {
  cid?: unknown;
  parentCid?: unknown;
  tip?: unknown;
}

// Whether the tip records of two replies to the same comment name one transaction on one chain, as
// the tip's own or as the one that carries a fee.
export const sharesTransaction = (a: TipClaimant | undefined, b: TipClaimant | undefined): boolean => {
  const tipA = getTip(a);
  const tipB = getTip(b);
  if (!tipA || !tipB || typeof a?.parentCid !== 'string' || a.parentCid !== b?.parentCid) {
    return false;
  }
  const keys = getTipTransactionKeys(tipA);
  return getTipTransactionKeys(tipB).some((key) => keys.includes(key));
};

// For each reply, by cid, the other replies to the same comment whose tip record names one of its
// transactions, the tip's or a fee's. One payment backs one tip: nothing in a transaction ties it to
// one reply, only to the tipped comment and to the tipper's wallets, so a community can write the same
// transaction into several records and each would verify on its own. Once two such records verify,
// neither is shown as a tip. A record that merely names the hash decides nothing: anyone can copy a
// public transaction hash, and a copy that does not verify takes nothing from the real tip.
export const getSharedTransactionClaims = <Reply extends TipClaimant>(replies: (Reply | undefined)[] | undefined): Map<string, Reply[]> => {
  const claims = new Map<string, { reply: Reply; cid: string }[]>();
  for (const reply of replies ?? []) {
    const tip = getTip(reply);
    if (!reply || !tip || typeof reply.cid !== 'string' || typeof reply.parentCid !== 'string') {
      continue;
    }
    for (const transactionKey of getTipTransactionKeys(tip)) {
      const key = `${reply.parentCid}\n${transactionKey}`;
      claims.set(key, [...(claims.get(key) ?? []), { reply, cid: reply.cid }]);
    }
  }
  // by cid, so a reply that shares several transactions with another is listed once, without a search per pair
  const others = new Map<string, Map<string, Reply>>();
  for (const rivals of claims.values()) {
    if (rivals.length < 2) {
      continue;
    }
    for (const { cid } of rivals) {
      const known = others.get(cid) ?? new Map<string, Reply>();
      for (const rival of rivals) {
        // a cid listed twice is one reply, not a rival of itself
        if (rival.cid !== cid) {
          known.set(rival.cid, rival.reply);
        }
      }
      others.set(cid, known);
    }
  }
  const shared = new Map<string, Reply[]>();
  for (const [cid, known] of others) {
    if (known.size) {
      shared.set(cid, [...known.values()]);
    }
  }
  return shared;
};

// What a comment was tipped: the verified tips on its loaded replies, summed per chain and token. A community
// cannot write to the tipped comment's own update, so this is the only total there is, and it
// covers only the replies the client has loaded. A tip that fails verifyTip is left out.
export const getVerifiedTipTotals = (parent: TipParty | undefined, replies: (TipParty | undefined)[] | undefined, community?: Community): Promise<TipTotal[]> => {
  const tipReplies = getTipReplies(parent, replies);
  if (!parent || !tipReplies.length) {
    return noTotals;
  }
  const keys = tipReplies.map((reply) => getVerifiedTipKey(reply, parent, community));
  const key = JSON.stringify(keys);
  return (
    verifiedTipTotals.get(key) ??
    remember(
      verifiedTipTotals,
      key,
      Promise.all(tipReplies.map((reply) => getVerifiedTip(reply, parent, community))).then((tips) => sumTips(tips.flatMap((tip) => tip ?? []))),
    )
  );
};

// ---------------------------------------------------------------------------------------------
// offering a tip
// ---------------------------------------------------------------------------------------------

// what of a comment decides whether its community would accept a reply to it
interface RepliedComment {
  removed?: unknown;
  deleted?: unknown;
  pendingApproval?: unknown;
  approved?: unknown;
  locked?: unknown;
  archived?: unknown;
  signature?: { publicKey?: unknown };
}

interface TipOffer {
  // the comment to tip
  comment: RepliedComment | undefined;
  // the post of its thread, which is the comment itself when a post is tipped; undefined while it is not loaded
  post: RepliedComment | undefined;
  community: { roles?: unknown; features?: unknown } | undefined;
  // the user: the address their role is listed under, and their signing key
  authorAddress: string | undefined;
  signerPublicKey: string | undefined;
  // When the community's ban of the user ends, in seconds, as far as this client can tell: a ban is written
  // into the updates of the banned author's own comments. undefined when it knows of none.
  banExpiresAt?: number;
}

const getReplyBlock = (comment: RepliedComment, what: string): string | undefined =>
  comment.removed
    ? `${what} was removed`
    : comment.deleted
      ? `${what} was deleted`
      : comment.pendingApproval
        ? `${what} is pending approval`
        : comment.approved === false
          ? `${what} was disapproved`
          : undefined;

// Why no tip is offered on a comment, or undefined when one can be. A tip is paid before its reply is
// published, so every reason the community would refuse the reply, or accept it and never show the tip,
// has to stop the tip before any money moves:
// - the comment is the user's own;
// - the community would reject a reply to it: the comment or its post is removed, deleted, pending
//   approval or disapproved, the post is archived, or locked while the user is no moderator, or the user
//   is banned;
// - the community replaces author identities (pseudonymityMode) and the user is no moderator: the reply
//   would be served under another key and without its wallets, so its tip could never be checked.
// The token list and the wallets of both authors are checked elsewhere.
export const getTipOfferBlock = (
  { comment, post, community, authorAddress, signerPublicKey, banExpiresAt }: TipOffer,
  nowSeconds = Date.now() / 1000,
): string | undefined => {
  if (!comment) {
    return 'the comment is not loaded';
  }
  if (typeof signerPublicKey === 'string' && comment.signature?.publicKey === signerPublicKey) {
    return "you can't tip your own comment";
  }
  if (!post) {
    return "the post of this thread is not loaded, so it can't be told whether a reply would be accepted";
  }
  const roles = community?.roles;
  const role: unknown = isPlainObject(roles) && authorAddress ? (roles[authorAddress] as { role?: unknown } | undefined)?.role : undefined;
  const isModerator = role === 'owner' || role === 'admin' || role === 'moderator';
  const replyBlock = getReplyBlock(comment, 'the comment') ?? getReplyBlock(post, 'the post');
  if (replyBlock) {
    return `${replyBlock}, so the community would reject the tip reply`;
  }
  if (post.archived) {
    return 'the post is archived, so the community would reject the tip reply';
  }
  if (post.locked && !isModerator) {
    return 'the post is locked, so the community would reject the tip reply';
  }
  if (banExpiresAt !== undefined && banExpiresAt > nowSeconds) {
    return 'you are banned from this community, so it would reject the tip reply';
  }
  const features = community?.features;
  if (isPlainObject(features) && features.pseudonymityMode && !isModerator) {
    return 'this community replaces author identities, so a tip from you could never be shown';
  }
  return undefined;
};

// The key of an entry of the user's own author.wallets whose proof is invalid, or undefined. A community
// rejects a publication that carries such an entry, so the reply could not carry the claim. An entry
// of another signature type is unknown, not invalid, and does no harm.
export const getInvalidWalletKey = (wallets: unknown, authorPublicKey: string | undefined, nowSeconds?: number): string | undefined =>
  isPlainObject(wallets) ? Object.keys(wallets).find((key) => verifyWalletProof(wallets[key], authorPublicKey, nowSeconds).outcome === 'invalid') : undefined;

// ---------------------------------------------------------------------------------------------
// sending a tip: what is left to send, and how its transactions ended
// ---------------------------------------------------------------------------------------------

// the part of a pending tip that says how far sending got: the hash of each fee's transaction and the tip's
interface TipSendProgress {
  // one per fee the tip owes
  fees?: { txHash?: string }[];
  txHash?: string;
}

// What a pending tip still has to broadcast. A transfer is sent only when none was recorded for it,
// which is what makes a resume after a reload safe. The fees go first so they get the lower nonces.
export const getTipSendPlan = ({ fees = [], txHash }: TipSendProgress): { sendFees: boolean[]; sendTip: boolean } => ({
  sendFees: fees.map((fee) => !fee.txHash),
  sendTip: !txHash,
});

// What the form says while one transaction of a delegated wallet is waited for before the next is sent.
// `what` is the transaction, `position` its place among the `total` this tip sends, counted from 1, and
// `batchedFees` how many fees the tip's transaction carries with it. A batch is one transaction, and is
// said to be one: only a tip that really sends several is described as sending them one at a time.
export const getMiningStatus = ({ what, position, total, batchedFees }: { what: 'fee' | 'tip'; position: number; total: number; batchedFees: number }): string => {
  const subject = what === 'tip' && batchedFees > 0 ? `the tip and its ${batchedFees > 1 ? 'fees' : 'fee'}` : `the ${what}`;
  if (total <= 1) {
    return `waiting for ${subject} to be mined${what === 'tip' && batchedFees > 0 ? ', in one transaction' : ''}...`;
  }
  return `waiting for ${subject} to be mined (transaction ${position} of ${total}): this wallet is a delegated account, and each of its transactions is mined before the next is sent...`;
};

// how waiting for one transaction ended
export type TransferWait = { ok: true } | { ok: false; error: string };

export type TipSettleOutcome =
  // all are mined and succeeded: the claim can be published
  | { type: 'mined' }
  // the tip is out and worth nothing without every fee: a failed fee can be sent again, and the claim published after it
  | { type: 'fee-failed'; error: string }
  // nothing is claimable, whatever happened to the fees
  | { type: 'tip-failed'; error: string };

// The tip and its fees are sent back to back and waited for together, so the tip can be out before a
// fee is known to have succeeded. A failed tip comes first: no fee makes it claimable.
export const getTipSettleOutcome = (tip: TransferWait, fees: TransferWait[] = []): TipSettleOutcome => {
  if (!tip.ok) {
    return { type: 'tip-failed', error: tip.error };
  }
  const failedFee = fees.find((fee) => !fee.ok);
  if (failedFee && !failedFee.ok) {
    return { type: 'fee-failed', error: failedFee.error };
  }
  return { type: 'mined' };
};

// ---------------------------------------------------------------------------------------------
// pending tips: what the hook keeps in memory and in the browser's storage, as pure steps
// ---------------------------------------------------------------------------------------------

// the hashes of a tip's fee transactions, as one value to compare
const getFeeHashes = (tip: TipSendProgress | undefined): string => (tip?.fees ?? []).map((fee) => fee.txHash ?? '').join(',');

// What the hook knows of each tip in progress, by the tipped comment's cid
export interface PendingTipFlow<T extends TipSendProgress> {
  pendingTips: Record<string, T | undefined>;
  // its transfers are mined
  mined: Record<string, boolean | undefined>;
  // its tip is mined but one of its fees reverted
  feeFailed: Record<string, boolean | undefined>;
  // its tip transaction was mined and failed
  tipFailed?: Record<string, boolean | undefined>;
}

// The flow after another tab saved or cleared tips: the stored tips are now the tips, and what was
// known about a transaction no longer applies to a tip whose transaction another tab changed. A failed
// fee in particular: once another tab has replaced it, "resend fee" here would pay it a third time.
export const getFlowAfterStorageChange = <T extends TipSendProgress>(flow: PendingTipFlow<T>, stored: Record<string, T>): PendingTipFlow<T> => ({
  pendingTips: stored,
  mined: Object.fromEntries(
    // every transaction of the tip: a fee another tab sent again is not one this tab saw mined
    Object.entries(flow.mined).map(([parentCid, mined]) => [parentCid, isSameTip(stored[parentCid], flow.pendingTips[parentCid]) && mined]),
  ),
  feeFailed: Object.fromEntries(
    Object.entries(flow.feeFailed).map(([parentCid, feeFailed]) => [
      parentCid,
      stored[parentCid] !== undefined && getFeeHashes(stored[parentCid]) === getFeeHashes(flow.pendingTips[parentCid]) && feeFailed,
    ]),
  ),
  // a tip another tab put in its place did not fail: its nonces may still be waited for
  tipFailed: Object.fromEntries(
    Object.entries(flow.tipFailed ?? {}).map(([parentCid, tipFailed]) => [parentCid, isSameTip(stored[parentCid], flow.pendingTips[parentCid]) && tipFailed]),
  ),
});

interface TipStorage {
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

// Saves one comment's tip under a key of its own, or clears it with `undefined`. Each tip has its own
// entry, so two tabs that save tips on two comments never write the same value, and neither can undo
// the other's. `stored` are the tips stored now, `pendingTips` what the hook should hold afterwards and
// `saved` whether the storage took it.
export const writePendingTip = <T>(
  storage: TipStorage,
  keyPrefix: string,
  current: Record<string, T | undefined>,
  stored: Record<string, T>,
  parentCid: string,
  pendingTip: T | undefined,
): { pendingTips: Record<string, T | undefined>; saved: boolean } => {
  try {
    if (pendingTip) {
      storage.setItem(`${keyPrefix}${parentCid}`, JSON.stringify(pendingTip));
    } else {
      storage.removeItem(`${keyPrefix}${parentCid}`);
    }
  } catch {
    // Memory stays as it was: a tip that could not be saved is not exposed, and one that could not be
    // cleared comes back from storage on reload, so it stays on screen with the reason.
    return { pendingTips: current, saved: false };
  }
  const merged: Record<string, T | undefined> = { ...stored, [parentCid]: pendingTip };
  if (!pendingTip) {
    delete merged[parentCid];
  }
  return { pendingTips: merged, saved: true };
};

// Why a tip can't be forgotten yet, or undefined when it can. Transactions of one wallet are mined in the
// order of their nonces. A tip that was signed and is not mined holds its nonces, and a later tip of the
// same wallet, signed behind it, can only be mined after it: forgetting the earlier one would leave the
// later one waiting for a nonce nothing fills. `ownNonces` are the nonces of this tip's signed
// transactions, `otherTips` those of each of the wallet's other saved tips on the same chain. `settled` says
// its transactions were all mined, whether they succeeded or not: a tip that reverted, or whose fee failed,
// has spent its nonces like one that went through, and nothing waits for them.
// A nonce of this tip that another saved tip holds as well was signed for twice, when one of the two never
// reached the RPC: whichever is mined there fills it, so nothing waits for this tip at that nonce. What a
// later tip does wait for is a nonce only this tip holds, below one of its own: forgetting this tip would
// drop the one signed transaction that can fill it.
export const getDiscardBlock = (ownNonces: number[], otherTips: number[][], settled: boolean): string | undefined => {
  if (settled) {
    return undefined;
  }
  const heldByOthers = new Set(otherTips.flat());
  const blocks = ownNonces.some((nonce) => !heldByOthers.has(nonce) && otherTips.some((nonces) => nonces.some((other) => other > nonce)));
  return blocks
    ? 'another tip of this wallet was signed after this one and can only be mined once this one is. Continue this tip first, or forget the later tip first: it is on another comment you tipped.'
    : undefined;
};

// The same tip: the same tip transaction and the same fee transactions. A wait for the receipts that
// started on one tip must not act on another that replaced it in the meantime, such as a fee another
// tab sent again.
export const isSameTip = (a: TipSendProgress | undefined, b: TipSendProgress | undefined): boolean =>
  a !== undefined && b !== undefined && a.txHash === b.txHash && getFeeHashes(a) === getFeeHashes(b);

// The flow after the wait for a tip's receipts ended: mined, or one of its fees failed. Unchanged when the tip
// held for this comment is no longer the one that was waited for.
export const getFlowAfterSettle = <T extends TipSendProgress>(
  flow: PendingTipFlow<T>,
  parentCid: string,
  settled: T,
  outcome: 'mined' | 'fee-failed',
): PendingTipFlow<T> => {
  if (!isSameTip(flow.pendingTips[parentCid], settled)) {
    return flow;
  }
  return {
    ...flow,
    mined: outcome === 'mined' ? { ...flow.mined, [parentCid]: true } : flow.mined,
    feeFailed: outcome === 'fee-failed' ? { ...flow.feeFailed, [parentCid]: true } : flow.feeFailed,
  };
};

// Whether the tip reply of a transaction is published by itself now. `publishedThisSession` is what
// this page published, and `storedPublished` what any page of this browser published before.
export const shouldPublishClaim = (txHash: string, publishedThisSession: ReadonlySet<string>, storedPublished: readonly string[]): boolean =>
  !publishedThisSession.has(txHash) && !storedPublished.includes(txHash);

// Why an ERC-20 amount can't be typed yet, or undefined when it can. Without its decimals an amount in
// whole tokens means nothing. A chain with no RPC url is named as that, since waiting never helps.
export const getDecimalsInputIssue = (token: { type: string; chainId: number }, rpcUrl: string | undefined, decimals: number | undefined): string | undefined => {
  if (token.type !== 'erc20' || decimals !== undefined) {
    return undefined;
  }
  return rpcUrl
    ? "the token's decimals could not be read, so an amount can't be typed yet: wait a few seconds and try again"
    : `no RPC url for chain id ${token.chainId}, set one in settings`;
};
