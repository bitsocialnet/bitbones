// What a tip has to pass before it is shown: the offline wallet check, then a lookup of its
// transactions, the tip's and each fee's, on its chain. The outcome of the lookup is kept in localStorage once the transaction is
// final, so a tip costs its RPC calls once. Only type imports are relative here, so the Node suite
// can load this file with its types stripped.
import { keccak256, stringToHex } from 'viem';
import type { Tip, TipCheck } from './tipping';
import type { OnChainFeeCheck, OnChainTipCheck, OnChainTipResult } from './tipping-chain';

// how deep a transaction has to be before what the chain says about it is kept for good
export const finalityConfirmations = 12;

export const verifiedTipsStorageKey = 'bitbonesVerifiedTips';

// why a transaction is not the one a tip or its fee claims, or undefined when it is
export const getOnChainError = (result: OnChainTipCheck, what: string): string | undefined => {
  if (!result.mined) {
    return `the ${what} transaction was not found on this chain`;
  }
  if (!result.succeeded) {
    return `the ${what} transaction failed`;
  }
  if (!result.sentByTipper) {
    return `the ${what} transaction was not sent by a wallet the tipper proved`;
  }
  if (!result.hasBinding) {
    return `the ${what} transaction does not end with the parent binding of the tipped comment`;
  }
  if (!result.matchesTip) {
    return `the ${what} transaction does not carry the transfer the record names: that token, between those wallets, of exactly that amount`;
  }
  return undefined;
};

// what the chain said about every transaction of a tip record: the tip's, and the one of each fee
export interface OnChainFacts {
  tip: OnChainTipCheck;
  fees: OnChainFeeCheck[];
}

// why a tip record is not chain-verified, or undefined when it is: the tip first, then each fee
export const getOnChainFactsError = ({ tip, fees }: OnChainFacts): string | undefined =>
  getOnChainError(tip, 'tip') ?? fees.map((fee) => getOnChainError(fee, `fee to ${fee.recipient}`)).find((error) => error !== undefined);

// One result per tip as the community wrote it, on the two comments it connects. The tip's own fields
// are part of the key: a community can rewrite the tip in a later update, and a result found for one
// amount or receiver says nothing about another. Hashed to keep an entry short.
export const getTipResultKey = (tip: Tip, replyCid: string, parentCid: string): string =>
  keccak256(
    stringToHex(
      JSON.stringify([
        // the rules the result was found under: one kept from before BSIP-24 was found under others
        'bsip-24',
        tip.chainId,
        tip.txHash.toLowerCase(),
        tip.type,
        tip.token?.toLowerCase() ?? '',
        tip.from.toLowerCase(),
        tip.to.toLowerCase(),
        tip.amount?.toString() ?? '',
        tip.tokenId ?? '',
        tip.fees.map((fee) => [fee.recipient.toLowerCase(), fee.txHash.toLowerCase(), fee.amount.toString(), fee.token?.toLowerCase() ?? '']),
        replyCid,
        parentCid,
      ]),
    ),
  );

// true for a tip that passed; for one that failed, what the chain said, so the reason can be shown
// again without asking the chain
export type StoredTipResult = true | OnChainFacts;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const getDefaultStorage = (): StorageLike | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

const onChainFacts = ['mined', 'succeeded', 'sentByTipper', 'hasBinding', 'matchesTip'] as const;

// the five facts alone, whatever else the object carries
const pickOnChainFacts = (result: OnChainTipCheck): OnChainTipCheck => ({
  mined: result.mined,
  succeeded: result.succeeded,
  sentByTipper: result.sentByTipper,
  hasBinding: result.hasBinding,
  matchesTip: result.matchesTip,
});

const pickFacts = ({ tip, fees }: OnChainFacts): OnChainFacts => ({
  tip: pickOnChainFacts(tip),
  fees: fees.map((fee) => ({ ...pickOnChainFacts(fee), recipient: fee.recipient })),
});

const hasOnChainFacts = (value: unknown): value is OnChainTipCheck =>
  Boolean(value) && typeof value === 'object' && onChainFacts.every((fact) => typeof (value as Record<string, unknown>)[fact] === 'boolean');

const parseStoredResult = (value: unknown): StoredTipResult | undefined => {
  if (value === true) {
    return true;
  }
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const { tip, fees } = value as { tip?: unknown; fees?: unknown };
  if (
    !hasOnChainFacts(tip) ||
    !Array.isArray(fees) ||
    !fees.every((fee): fee is OnChainFeeCheck => hasOnChainFacts(fee) && typeof (fee as { recipient?: unknown }).recipient === 'string')
  ) {
    return undefined;
  }
  return pickFacts({ tip, fees });
};

// the last text read from storage and what it parsed to: a thread can verify many tips in a row
let lastRead: { text: string; results: Record<string, StoredTipResult> } | undefined;

export const readStoredTipResults = (storage: StorageLike | undefined = getDefaultStorage()): Record<string, StoredTipResult> => {
  let text: string | null | undefined;
  try {
    text = storage?.getItem(verifiedTipsStorageKey);
  } catch {}
  if (!text) {
    return {};
  }
  if (lastRead?.text === text) {
    return lastRead.results;
  }
  const results: Record<string, StoredTipResult> = {};
  try {
    const stored: unknown = JSON.parse(text);
    for (const [key, value] of Object.entries(stored && typeof stored === 'object' ? stored : {})) {
      const result = parseStoredResult(value);
      if (result) {
        results[key] = result;
      }
    }
  } catch {}
  lastRead = { text, results };
  return results;
};

// Sets one tip's result, or forgets it when `result` is undefined. Storage is read again first, so a
// result another tab wrote in the meantime is kept.
export const writeStoredTipResult = (key: string, result: StoredTipResult | undefined, storage: StorageLike | undefined = getDefaultStorage()): void => {
  if (!storage) {
    return;
  }
  const results = { ...readStoredTipResults(storage) };
  if (result === undefined) {
    if (!(key in results)) {
      return;
    }
    delete results[key];
  } else {
    results[key] = result === true ? true : pickFacts(result);
  }
  try {
    storage.setItem(verifiedTipsStorageKey, JSON.stringify(results));
  } catch {}
};

// What of a lookup is kept for good, or undefined when it has to be asked again. A transaction that is
// deep enough does not change, so neither does what it says: that the record is paid as written, or that
// a transaction of it reverted, was sent by someone else, lacks the binding or moves something else. A
// transaction that is missing or still shallow can yet change, and a lookup that could not be made says
// nothing. `confirmations` is the depth of the shallowest transaction of the record.
export const getResultToStore = (facts: OnChainFacts, confirmations: number | undefined): StoredTipResult | undefined => {
  if (!facts.tip.mined || facts.fees.some((fee) => !fee.mined) || confirmations === undefined || confirmations < finalityConfirmations) {
    return undefined;
  }
  return getOnChainFactsError(facts) ? pickFacts(facts) : true;
};

type OfflineFacts = Pick<TipCheck, 'isReplyToParent' | 'differentAuthors' | 'senderProven' | 'receiverProven'>;

export interface TipVerificationFailure {
  status: 'failed';
  tip: Tip;
  resultKey: string;
  // one line, for the row
  error: string;
  offline: OfflineFacts;
  // what the chain said about the record's transactions, when it was asked
  onChain?: OnChainFacts;
  // the RPC's own error, when the chain could not be asked. The RPC url is cut out of it.
  rpcError?: string;
  // the failure is the stored one, and is not asked again until rechecked
  stored: boolean;
}

export type TipVerification =
  | { status: 'verified'; tip: Tip; resultKey: string }
  | { status: 'no-rpc'; tip: Tip; resultKey: string }
  // the tip verifies, and so does another reply's tip that names one of its transactions: neither counts
  | { status: 'shared'; tip: Tip; resultKey: string }
  | TipVerificationFailure;

// One payment backs one tip: a verified tip stops being one once another loaded reply's tip names one of
// its transactions and verifies too. Every such record fails, as nothing says which of them the payment
// was for. A record that names the transaction and does not verify takes nothing from this one.
export const rankTipVerification = (verification: TipVerification | undefined, sharedClaims: (TipVerification | undefined)[]): TipVerification | undefined =>
  verification?.status === 'verified' && sharedClaims.some((other) => other?.status === 'verified')
    ? { status: 'shared', tip: verification.tip, resultKey: verification.resultKey }
    : verification;

export interface CheckedTip {
  // the offline check of the tip, and why it failed if it did
  check: TipCheck;
  offlineError?: string;
  replyCid: string;
  parentCid: string;
  // the RPC of the tip's chain, when one is set
  rpcUrl?: string;
}

// RPC urls often carry an API key, and an error is shown and copied
const withoutRpcUrl = (message: string, rpcUrl: string): string => message.split(rpcUrl).join('[rpc url]');

// Decides whether a tip is shown as verified: wallet-checked, and then chain-verified, which covers the
// tip's transaction and the one of every fee the record names. What the community asks for now, its
// token list and fees, is not part of it: those can change after a tip was accepted. Never rejects.
export const verifyCheckedTip = async (
  { check, offlineError, replyCid, parentCid, rpcUrl }: CheckedTip,
  checkOnChain: (rpcUrl: string, tip: Tip) => Promise<OnChainTipResult>,
  storage: StorageLike | undefined = getDefaultStorage(),
): Promise<TipVerification> => {
  const { tip } = check;
  const resultKey = getTipResultKey(tip, replyCid, parentCid);
  const offline: OfflineFacts = {
    isReplyToParent: check.isReplyToParent,
    differentAuthors: check.differentAuthors,
    senderProven: check.senderProven,
    receiverProven: check.receiverProven,
  };
  const failed = (failure: Pick<TipVerificationFailure, 'error' | 'onChain' | 'rpcError' | 'stored'>): TipVerificationFailure => ({
    status: 'failed',
    tip,
    resultKey,
    offline,
    ...failure,
  });
  // the wallet proofs are checked on every display, before anything stored is trusted
  if (offlineError) {
    return failed({ error: offlineError, stored: false });
  }
  const stored = readStoredTipResults(storage)[resultKey];
  if (stored === true) {
    return { status: 'verified', tip, resultKey };
  }
  if (stored) {
    return failed({ error: getOnChainFactsError(stored) ?? 'the tip transaction failed its check', onChain: stored, stored: true });
  }
  if (!rpcUrl) {
    return { status: 'no-rpc', tip, resultKey };
  }
  let result: OnChainTipResult;
  try {
    result = await checkOnChain(rpcUrl, tip);
  } catch (error) {
    const rpcError = withoutRpcUrl(error instanceof Error ? error.message : String(error), rpcUrl);
    return failed({ error: `could not check the chain: ${rpcError.split('\n')[0]}`, rpcError, stored: false });
  }
  const onChain = pickFacts(result);
  const toStore = getResultToStore(onChain, result.confirmations);
  if (toStore) {
    writeStoredTipResult(resultKey, toStore, storage);
  }
  const error = getOnChainFactsError(onChain);
  return error ? failed({ error, onChain, stored: toStore !== undefined }) : { status: 'verified', tip, resultKey };
};

// Whether a failure can still turn into another answer, and so is asked of the chain again while the
// tip is on screen: the RPC could not answer, or what it said is not final. A tip is often seen
// before its transaction is mined. A failed wallet proof and a stored failure stay as they are.
export const isRetryableTipFailure = (verification: TipVerification | undefined): boolean =>
  verification?.status === 'failed' && !verification.stored && Boolean(verification.onChain || verification.rpcError);

// how long to wait before the chain is asked again: 15 seconds, doubled each time, up to 5 minutes
export const getTipRetryDelay = (attempt: number): number => Math.min(15_000 * 2 ** Math.max(0, attempt), 300_000);

// everything known about a failed tip, as text to paste into a report. It names no RPC url.
export const getTipErrorReport = ({ error, tip, offline, onChain, rpcError, stored }: TipVerificationFailure): string =>
  JSON.stringify(
    {
      error,
      tip: {
        chainId: tip.chainId,
        txHash: tip.txHash,
        type: tip.type,
        token: tip.token,
        from: tip.from,
        to: tip.to,
        amount: tip.amount?.toString(),
        tokenId: tip.tokenId,
        fees: tip.fees.map((fee) => ({ recipient: fee.recipient, txHash: fee.txHash, amount: fee.amount.toString(), token: fee.token })),
      },
      checks: { ...offline, ...onChain?.tip, fees: onChain?.fees },
      rpcError,
      storedResult: stored,
    },
    null,
    2,
  );
