import { useAccount, useComment, useValidateComment } from '@bitsocial/bitsocial-react-hooks';
import type { Account, ChallengeVerification, Comment, PublishCommentOptions } from '@bitsocial/bitsocial-react-hooks';
import { useEffect, useMemo } from 'react';
import type { Hash, Hex } from 'viem';
import { create } from 'zustand';
import {
  buildTipClaim,
  formatTokenAmount,
  getParentBindingSuffix,
  getMiningStatus,
  getOwedFees,
  getDiscardBlock,
  getTip,
  getInvalidWalletKey,
  getTokenKey,
  isBurnAddress,
  getTipAmountError,
  getTipClaimPublishOptions,
  getFlowAfterSettle,
  getFlowAfterStorageChange,
  isSameTip,
  isPendingTipSender,
  getKeyAddressFromPublicKey,
  getPartyKeyAddress,
  getProvenWalletAddresses,
  getTipRecipient,
  getTipSendPlan,
  getTipSettleOutcome,
  shouldPublishClaim,
  writePendingTip,
} from '../lib/tipping';
import '../lib/tipping-comment';
import type { TipToken, TipTokenType, TippingConfig, TransferWait } from '../lib/tipping';
import {
  areAllMined,
  ensureBroadcast,
  sendsOneAtATime,
  waitUntilMined,
  getBatchSupport,
  signBatch,
  simulateBatch,
  batchImplementation,
  ensureRpcChainId,
  getBalance,
  getPendingNonce,
  getNonceAfter,
  getSignedNonce,
  getPendingTipSenderAddress,
  getTipsSharingNonces,
  getTokenInfo,
  isTransactionKnown,
  isTransferDead,
  signTransfer,
  simulateTransfer,
  TransferFailedError,
  waitForTransaction,
} from '../lib/tipping-chain';
import type { GasFees } from '../lib/tipping-chain';
import { alertChallengeVerificationFailed } from '../lib/utils';
import { ensureInAppWallet, getCurrentAccount, getInAppWallet } from './use-in-app-wallet';
import usePublishCommentWithAbandon from './use-publish-comment-with-abandon';
import { getTippingRpcUrl } from './use-tipping-settings';

// Each pending tip is stored under a key of its own, this prefix and the tipped comment's cid: a tab that
// saves one tip never rewrites another's.
const STORAGE_PREFIX = 'bitbonesPendingTip:';
// where every pending tip was kept as one map, before each had its own key
const LEGACY_STORAGE_KEY = 'bitbonesPendingTips';
// The transactions whose tip reply was published, kept apart from the pending tips so that marking one
// does not change the tip a publish is running for. The community's verdict arrives over pubsub, and a
// page reloaded before it would otherwise publish the same claim again.
const CLAIMS_STORAGE_KEY = 'bitbonesPublishedClaims';

const readPublishedClaims = (): string[] => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(CLAIMS_STORAGE_KEY) || '[]');
    return Array.isArray(stored) ? stored.filter((hash): hash is string => typeof hash === 'string') : [];
  } catch {
    return [];
  }
};

// The tip transfer itself, kept so a tip can still be sent after a reload once its fees are paid.
interface PendingTransfer {
  token: { chainId: number; type: TipTokenType; address?: string };
  to: string;
  // base units for native and erc20, the token id for erc721
  amountOrTokenId: string;
}

// One fee the tip owes, kept so it can still be paid after a reload
interface PendingFee {
  // the address it is paid to, in lowercase: the key it has in the claim
  recipient: string;
  // the ERC-20 it is paid in; undefined for the chain's coin
  token?: string;
  // base units
  amount: string;
  // undefined until it is signed
  txHash?: string;
  // the signed transaction, where the fee has one of its own
  raw?: string;
  // it goes in the tip's transaction, as one transfer of a batch, and has no transaction of its own
  batched?: boolean;
}

// A tip in progress, from its fees being sent to its reply being accepted. It is saved the moment
// a transfer has a hash, because from then on the money is gone and only the claim can be lost.
interface PendingTip {
  // the account that started the tip: its in-app wallet sent the transfers and its author publishes the claim
  accountId?: string;
  senderAddress?: string;
  communityAddress: string;
  parentCid: string;
  postCid: string;
  content: string;
  chainId: number;
  transfer: PendingTransfer;
  // undefined until the tip is sent, right after the fees
  txHash?: string;
  // every fee the tip owes, each with the transaction that carries it once it is signed
  fees?: PendingFee[];
  // the confirmations the community asked for on this chain when the tip was started
  confirmations?: number;
  // the tip and its `batched` fees are sent as one transaction, which the in-app wallet sends to itself
  batch?: boolean;
  // the entry the old map of pending tips held for this tip when this record was saved over it, as text
  supersededLegacy?: string;
  // The signed transaction behind the hash, saved before it is broadcast so that a broadcast whose
  // response was lost is sent again instead of signed anew. Records from before have none.
  txRaw?: string;
}

// a record saved before BSIP-24, when a tip owed at most one fee, to one recipient named apart
interface LegacyPendingTip extends PendingTip {
  fee?: { token?: string; amount: string; to: string };
  feeTxHash?: string;
  feeRaw?: string;
}

const migratePendingTip = ({ fee, feeTxHash, feeRaw, ...pendingTip }: LegacyPendingTip): PendingTip =>
  fee && !pendingTip.fees
    ? { ...pendingTip, fees: [{ recipient: fee.to.toLowerCase(), token: fee.token, amount: fee.amount, txHash: feeTxHash, raw: feeRaw }] }
    : pendingTip;

// A stored record as a pending tip, or undefined: one saved without a chain id names no chain, and one
// without its transfer is from before transactions carried the parent binding, so its claim can't be
// built or its tip sent. The fees are read as a list wherever a tip is shown, and there is no error boundary.
const parseStoredTip = (stored: LegacyPendingTip | undefined): PendingTip | undefined =>
  stored && typeof stored === 'object' && typeof stored.chainId === 'number' && stored.transfer && (stored.fees === undefined || Array.isArray(stored.fees))
    ? migratePendingTip(stored)
    : undefined;

const readLegacyPendingTips = (): Record<string, LegacyPendingTip> => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) || '{}');
    return stored && typeof stored === 'object' ? (stored as Record<string, LegacyPendingTip>) : {};
  } catch {
    return {};
  }
};

const readStoredPendingTips = (): Record<string, PendingTip> => {
  const pendingTips: Record<string, PendingTip> = {};
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(STORAGE_PREFIX)) {
        continue;
      }
      let pendingTip: PendingTip | undefined;
      try {
        pendingTip = parseStoredTip(JSON.parse(localStorage.getItem(key) || 'null'));
      } catch {}
      if (pendingTip) {
        pendingTips[key.substring(STORAGE_PREFIX.length)] = pendingTip;
      }
    }
    // A record in the old map counts until it has a key of its own, and over the one under that key: the
    // map is only there when a tab of an earlier build wrote it after this build emptied it.
    // Not an entry this build saved over already, which it could then not take out of the map: the record
    // under the tip's own key names the entry it replaced.
    for (const [parentCid, stored] of Object.entries(readLegacyPendingTips())) {
      const pendingTip = parseStoredTip(stored);
      if (pendingTip && pendingTips[parentCid]?.supersededLegacy !== JSON.stringify(stored)) {
        pendingTips[parentCid] = pendingTip;
      }
    }
  } catch {}
  return pendingTips;
};

// Takes one tip out of the old map, or moves every tip of it to a key of its own. The map is rewritten as a
// whole, which is why it was replaced; a failure leaves it as it was, and it is read until it is gone.
// A map found here was written by a tab that still runs a build from before, after this build emptied it:
// such a tab writes only the tips it has just changed, a transfer it signed among them. So its records are
// the newer ones and replace the copies under their own keys. Left as they were, the tip would look unsent
// here and be signed and paid a second time.
const dropLegacyPendingTip = (parentCid?: string) => {
  try {
    const legacy = readLegacyPendingTips();
    if (parentCid === undefined) {
      for (const [legacyCid, stored] of Object.entries(legacy)) {
        if (parseStoredTip(stored)) {
          localStorage.setItem(`${STORAGE_PREFIX}${legacyCid}`, JSON.stringify(migratePendingTip(stored)));
        }
      }
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } else if (parentCid in legacy) {
      delete legacy[parentCid];
      localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(legacy));
    }
  } catch {}
};
if (typeof localStorage !== 'undefined') {
  dropLegacyPendingTip();
}

interface TipState {
  pendingTips: Record<string, PendingTip | undefined>;
  // what the tip of a parent comment is doing right now, while it is doing something
  status: Record<string, string | undefined>;
  error: Record<string, string | undefined>;
  // its transfers are mined, so its reply can be published
  mined: Record<string, boolean | undefined>;
  // its tip is mined but one of its fees reverted, so that fee can be sent again
  feeFailed: Record<string, boolean | undefined>;
  // its tip transaction was mined and failed: there is nothing to claim, and its nonces are spent
  tipFailed: Record<string, boolean | undefined>;
  // how many confirmations its transfers were waited for, when `mined` was set
  minedDepth: Record<string, number | undefined>;
  // why no tip is offered on the comment right now, as its open form last saw it
  offerBlock: Record<string, string | undefined>;
  // its reply was accepted but its record could not be deleted: publishing it again would send a second reply
  accepted: Record<string, boolean | undefined>;
  // the transactions whose reply was published, here or before this page loaded
  publishedClaims: string[];
  // false when the browser would not save it, which a transfer must not be sent after
  setPendingTip: (parentCid: string, pendingTip: PendingTip | undefined) => boolean;
}

const useTipStore = create<TipState>((setState, getState) => ({
  pendingTips: readStoredPendingTips(),
  status: {},
  error: {},
  mined: {},
  feeFailed: {},
  tipFailed: {},
  minedDepth: {},
  offerBlock: {},
  accepted: {},
  publishedClaims: readPublishedClaims(),
  setPendingTip: (parentCid, pendingTip) => {
    // Only this comment's entry is written. What the hook holds afterwards is what is stored now, not this
    // tab's map: another tab may have saved or cleared a tip on another comment since this one loaded.
    // Whatever the old map still holds of this tip is older than what is written now: left to be read, it
    // would stand in place of the transfers signed since, and they would be paid again. A save names the
    // entry it replaces before that entry is taken out, so that neither failure loses anything: a save that
    // fails leaves the entry where it was, and an entry that can't be taken out afterwards is no longer read.
    const legacyEntry = readLegacyPendingTips()[parentCid];
    if (!pendingTip) {
      dropLegacyPendingTip(parentCid);
    }
    const record = pendingTip && { ...pendingTip, supersededLegacy: legacyEntry ? JSON.stringify(legacyEntry) : undefined };
    const { pendingTips, saved } = writePendingTip(localStorage, STORAGE_PREFIX, getState().pendingTips, readStoredPendingTips(), parentCid, record);
    if (saved) {
      if (pendingTip) {
        dropLegacyPendingTip(parentCid);
      }
      // What is known about each tip stays only with the tip it was learned of: this also installs what
      // another tab saved for other comments, and a tip replaced there did not fail or get mined here.
      const stored = Object.fromEntries(Object.entries(pendingTips).flatMap(([cid, tip]) => (tip ? [[cid, tip]] : [])));
      setState((state) => getFlowAfterStorageChange(state, stored));
    }
    return saved;
  },
}));

// the tips another tab saved or cleared
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === CLAIMS_STORAGE_KEY) {
      useTipStore.setState({ publishedClaims: readPublishedClaims() });
    }
    // a tab of an earlier build wrote the old map again
    if (event.key === LEGACY_STORAGE_KEY && event.newValue !== null) {
      dropLegacyPendingTip();
    }
    // a null key is the whole storage being cleared
    if (event.key === null || event.key === LEGACY_STORAGE_KEY || event.key.startsWith(STORAGE_PREFIX)) {
      useTipStore.setState((state) => getFlowAfterStorageChange(state, readStoredPendingTips()));
    }
  });
}

const setStatus = (parentCid: string, status: string | undefined) => useTipStore.setState((state) => ({ status: { ...state.status, [parentCid]: status } }));
const setError = (parentCid: string, error: string | undefined) => useTipStore.setState((state) => ({ error: { ...state.error, [parentCid]: error } }));

// Marks a transaction's reply as published, or no longer published when it failed or was refused.
// Merged into what is stored now, since another tab may have marked another one.
const setClaimPublished = (txHash: string, published: boolean) => {
  const claims = readPublishedClaims().filter((hash) => hash !== txHash);
  if (published) {
    claims.push(txHash);
  }
  try {
    localStorage.setItem(CLAIMS_STORAGE_KEY, JSON.stringify(claims));
  } catch {
    // not remembered across a reload: the page's own record of it still guards this session
  }
  useTipStore.setState({ publishedClaims: claims });
};

const getErrorMessage = (error: unknown): string => (error as { shortMessage?: string })?.shortMessage || (error instanceof Error ? error.message : String(error));

// One tab at a time works on the tip of a comment: a step reads the tip's record, sends, and writes it
// back, and two tabs doing that on one tip would each overwrite what the other signed. The lock is the
// browser's and is not waited for. A browser without the Web Locks API runs the step unlocked, as before.
const withTipLock = async (parentCid: string, step: () => Promise<void>): Promise<void> => {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return step();
  }
  const ran = await navigator.locks.request(`bitbones-tip:${parentCid}`, { ifAvailable: true }, async (lock) => {
    if (!lock) {
      return false;
    }
    // what another tab did to this tip before it let go of the lock
    useTipStore.setState((state) => getFlowAfterStorageChange(state, readStoredPendingTips()));
    await step();
    return true;
  });
  if (!ran) {
    throw Error('this tip is being sent or continued in another tab. Wait for it there.');
  }
};

// runs one step of a tip at a time per parent comment, and reports how it ended
const run = async (parentCid: string, step: () => Promise<void>): Promise<void> => {
  if (useTipStore.getState().status[parentCid]) {
    return;
  }
  setError(parentCid, undefined);
  setStatus(parentCid, 'starting...');
  try {
    await withTipLock(parentCid, step);
  } catch (error) {
    console.warn(error);
    setError(parentCid, getErrorMessage(error));
  } finally {
    setStatus(parentCid, undefined);
  }
};

// Always check the account and chain, including when only waiting for saved transactions.
const getPendingTipRpc = async (account: Account | undefined, pendingTip: PendingTip) => {
  // another account would send the rest from its own wallet, and its fees and tip would not match
  if (pendingTip.accountId && pendingTip.accountId !== account?.id) {
    throw Error('this tip was started by another account, switch back to it to continue');
  }
  const rpcUrl = getTippingRpcUrl(pendingTip.chainId, account?.chainProviders);
  if (!rpcUrl) {
    throw Error(`no RPC url for chain id ${pendingTip.chainId}, set one in settings`);
  }
  // the RPC may have been changed since the tip was started
  await ensureRpcChainId(rpcUrl, pendingTip.chainId);
  return rpcUrl;
};

// Only new signatures require the original wallet. A signed tip can outlive a wallet rotation.
const getSigningWallet = (account: Account | undefined, pendingTip: PendingTip) => {
  const inAppWallet = getInAppWallet(getCurrentAccount(account?.id));
  if (!inAppWallet) {
    throw Error('this account has no in-app wallet to pay from');
  }
  if (!isPendingTipSender(inAppWallet, pendingTip.senderAddress)) {
    throw Error('this tip was started with a different wallet. Check earlier transfers before trying again.');
  }
  return inAppWallet;
};

const getFeeTransfer = (pendingTip: PendingTip, fee: PendingFee) => ({
  token: { chainId: pendingTip.chainId, type: fee.token ? ('erc20' as const) : ('native' as const), address: fee.token },
  to: fee.recipient,
  amountOrTokenId: BigInt(fee.amount),
});

// an ERC-20 that returns false instead of reverting would leave a successful receipt and no tokens moved
const getExpectedTipTransfer = ({ transfer }: PendingTip) =>
  transfer.token.type === 'erc20' && transfer.token.address ? { token: transfer.token.address, to: transfer.to, amount: BigInt(transfer.amountOrTokenId) } : undefined;

const getExpectedFeeTransfer = (fee: PendingFee) => (fee.token ? { token: fee.token, to: fee.recipient, amount: BigInt(fee.amount) } : undefined);

// the transactions of a tip in the order they are sent: each fee, then the tip
const getTransactions = (pendingTip: PendingTip): { what: 'fee' | 'tip'; hash?: string; raw?: string }[] => [
  ...(pendingTip.fees ?? []).map((fee) => ({ what: 'fee' as const, hash: fee.txHash, raw: fee.raw })),
  { what: 'tip' as const, hash: pendingTip.txHash, raw: pendingTip.txRaw },
];

// the tip without the transactions at these positions of getTransactions, which are signed again on the next try
const withoutTransactions = (pendingTip: PendingTip, positions: Set<number>): PendingTip => {
  const tipDropped = positions.has(pendingTip.fees?.length ?? 0);
  // a fee that rides in the tip's transaction goes with it
  const isDropped = (fee: PendingFee, index: number) => positions.has(index) || (tipDropped && !fee.raw && fee.txHash !== undefined && fee.txHash === pendingTip.txHash);
  const fees = (pendingTip.fees ?? []).map((fee, index) => {
    if (!isDropped(fee, index)) {
      return fee;
    }
    const { txHash: _txHash, raw: _raw, ...unsent } = fee;
    return unsent;
  });
  const { txHash, txRaw, ...rest } = pendingTip;
  return { ...rest, ...(pendingTip.fees && { fees }), ...(!tipDropped && { txHash, txRaw }) };
};

// Where the next transaction of a sender goes: after every transaction the RPC counts as pending, and
// after those saved here that the RPC has seen, which may be from another tab. The RPC's pending count can
// lag behind a transaction broadcast seconds ago (a public RPC answers from several nodes), and a second
// transaction at the same nonce is refused or replaces the first. A saved transaction the RPC has never
// seen is not counted: nothing holds its nonce, and a later tip signed after it could not be mined until
// it was sent. It is dropped as dead once another transaction takes its nonce. An answer that can't be read
// counts it, which at worst leaves a gap that continuing the earlier tip fills.
const getNextNonce = async (rpcUrl: string, address: string, pendingTip: PendingTip): Promise<number> => {
  const related = await getTipsSharingNonces({ chainId: pendingTip.chainId, senderAddress: address }, Object.values(readStoredPendingTips()));
  const saved = related.flatMap(getTransactions);
  const seen = await Promise.all(
    saved.map(async ({ hash, raw }) => (hash && raw && (await isTransactionKnown(rpcUrl, hash).catch(() => true)) ? getNonceAfter(raw) : 0)),
  );
  return Math.max(await getPendingNonce(rpcUrl, address), ...seen);
};

const setMined = (parentCid: string, mined: boolean) => useTipStore.setState((state) => ({ mined: { ...state.mined, [parentCid]: mined } }));
const setFeeFailed = (parentCid: string, feeFailed: boolean) => useTipStore.setState((state) => ({ feeFailed: { ...state.feeFailed, [parentCid]: feeFailed } }));

// The end of a wait as a value, so a fee's and the tip's can be told apart when all are waited for.
// Only a transaction that was mined and failed is a failure: a timeout or an RPC error rejects, so the
// tip stays resumable and no second fee is offered while the first may still be mined.
const toTransferWait = (wait: Promise<void>): Promise<TransferWait> =>
  wait.then<TransferWait, TransferWait>(
    () => ({ ok: true }),
    (error: unknown): TransferWait => {
      if (error instanceof TransferFailedError) {
        return { ok: false, error: error.message };
      }
      throw error;
    },
  );

// One send at a time: two tips on different comments would read the same pending nonce and replace
// each other. Held only while transactions are broadcast, never while waiting for them to be mined.
// The lock is the browser's, so it holds across tabs too, which share the wallet and its nonces. A
// browser without the Web Locks API falls back to a queue of this tab's own sends.
let sendQueue: Promise<unknown> = Promise.resolve();
const withSendLock = <T>(task: () => Promise<T>): Promise<T> => {
  const locked = (): Promise<T> => (typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request('bitbones-tip-send', task) : task());
  const result = sendQueue.then(locked, locked);
  sendQueue = result.catch(() => undefined);
  return result;
};

// Whether the RPC knows a transaction, asked a few times: an RPC that answers from several nodes can miss
// one that was broadcast a moment ago, and a transaction dropped on one such answer would be signed and
// paid a second time.
const isSeen = async (rpcUrl: string, hash: string): Promise<boolean> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await isTransactionKnown(rpcUrl, hash)) {
      return true;
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  return false;
};

// Makes sure the RPC has every signed transaction of a tip, the fees first so they are the ones in front
// in the queue, or mined first where the wallet sends one at a time. This is also what a resume does for a transaction that was saved but is not known to the RPC.
const broadcast = async (rpcUrl: string, parentCid: string, pendingTip: PendingTip): Promise<void> => {
  const transactions = getTransactions(pendingTip);
  // Older records with hashes alone can still be confirmed but have nothing to rebroadcast.
  const total = transactions.filter(({ hash, raw }) => hash && raw).length;
  if (!total) return;
  const address = await getPendingTipSenderAddress(pendingTip);
  if (!address) throw Error('could not recover the sender of this signed tip');
  // A delegated wallet, which the first batch makes of the in-app wallet for good, has one transaction in
  // flight at a time: each is waited for before the next is sent, the last one too, so that the next tip of
  // this wallet does not find one still in flight. The send lock is held meanwhile, across tabs. A wait
  // that times out leaves what was signed as it is, and "continue" picks it up.
  const oneAtATime = await sendsOneAtATime(
    rpcUrl,
    address,
    transactions.flatMap(({ raw }) => raw ?? []),
  );
  const batchedFees = (pendingTip.fees ?? []).filter((fee) => !fee.raw && fee.txHash !== undefined && fee.txHash === pendingTip.txHash).length;
  let sent = 0;
  let position = 0;
  try {
    for (; position < transactions.length; position++) {
      const { hash, raw, what } = transactions[position];
      if (hash && raw) {
        await ensureBroadcast(rpcUrl, { hash: hash as Hash, raw: raw as Hex });
        sent += 1;
        if (oneAtATime) {
          setStatus(parentCid, getMiningStatus({ what, position: sent, total, batchedFees }));
          await waitUntilMined(rpcUrl, hash);
        }
      }
    }
  } catch (error) {
    // The RPC's error, or none, does not say the transaction was not taken: only a nonce another
    // transaction used does. Otherwise what was signed stays, and the next try sends the same transaction.
    const failed = transactions[position];
    if (failed.hash && failed.raw && (await isTransferDead(rpcUrl, { hash: failed.hash as Hash, raw: failed.raw as Hex }, address))) {
      // It can never be mined: forget it, and the next try signs it again at a fresh nonce. Those signed
      // behind it are kept as they are, whatever the RPC says of them: one that went out and was missed here
      // would be paid twice if it were signed again, while one that never went out only costs another try,
      // as it is found dead in turn once its nonce is taken.
      useTipStore.getState().setPendingTip(parentCid, withoutTransactions(pendingTip, new Set([position])));
      throw Error(`the ${failed.what} transaction can never be mined, another transaction took its nonce. It was dropped: continue to send it again.`);
    }
    throw error;
  }
};

// Sends what is not sent yet, the fees first and the tip right behind them, then waits once for all.
// The tip is not held back until the fees are mined: they have the lower nonces, so they are mined first
// or in the same block, and a fee that fails anyway can be sent again (resendFee) before the reply.
// Safe to run again after a reload: each transfer is sent only when none was recorded for it.
// `minConfirmations` is what the community asks for now, where its options are loaded. `gasFees` are the
// fees the transfers were just simulated with, each fee's and then the tip's: a tip signed right after
// its simulation is signed with the cap its cost was checked at.
const settle = async (
  account: Account | undefined,
  parentCid: string,
  minConfirmations?: number,
  gasFees?: { fees: (GasFees | undefined)[]; tip: GasFees; readAt: number },
): Promise<void> => {
  const { setPendingTip } = useTipStore.getState();
  const storedPendingTip = useTipStore.getState().pendingTips[parentCid];
  if (!storedPendingTip) {
    return;
  }
  // updated as the transfers get their hashes, which a closure can't narrow
  let pendingTip: PendingTip = storedPendingTip;
  const rpcUrl = await getPendingTipRpc(account, pendingTip);
  const parentBinding = getParentBindingSuffix(parentCid);
  setFeeFailed(parentCid, false);

  // The fees the cost was checked at are signed with only while they are fresh, as asked at each signing.
  // The user may have left the confirm dialog open for minutes, and the send lock and the nonce read take
  // time too: a cap from then can be below what a block asks for now, and the transfers would sit unmined
  // and hold the wallet's later nonces. Signing then reads the fees again.
  const getFreshGasFees = () => (gasFees && Date.now() - gasFees.readAt < maxGasFeesAgeMs ? gasFees : undefined);
  const { sendFees, sendTip } = getTipSendPlan(pendingTip);
  const sendAnyFee = sendFees.some(Boolean);
  const feesText = sendFees.filter(Boolean).length > 1 ? 'fees' : 'fee';
  setStatus(
    parentCid,
    sendAnyFee || sendTip
      ? sendAnyFee && sendTip
        ? `sending the ${feesText} and the tip...`
        : sendAnyFee
          ? `sending the ${feesText}...`
          : 'sending the tip...'
      : 'checking that the transactions were sent...',
  );
  await withSendLock(async () => {
    if (sendAnyFee || sendTip) {
      const { privateKey, address } = getSigningWallet(account, pendingTip);
      // All are signed before any is saved or sent, so a signing failure leaves nothing behind. The
      // nonce is read once and counted up by hand: the RPC's pending count can lag behind a transaction just sent.
      let nonce = await getNextNonce(rpcUrl, address, pendingTip);
      // The fees that ride in the tip's transaction, when the tip is still to be sent and the wallet can
      // still send a batch. Otherwise each is sent on its own, as a fee that was never batched is.
      const batchSupport = pendingTip.batch && sendTip ? await getBatchSupport(rpcUrl, pendingTip.chainId, address).catch(() => undefined) : undefined;
      const isBatched = (fee: PendingFee, index: number) => Boolean(batchSupport && fee.batched && sendFees[index]);
      const fees: PendingFee[] = [];
      for (const [index, fee] of (pendingTip.fees ?? []).entries()) {
        const signed =
          sendFees[index] && !isBatched(fee, index)
            ? await signTransfer({ rpcUrl, privateKey, ...getFeeTransfer(pendingTip, fee), parentBinding, nonce: nonce++, fees: getFreshGasFees()?.fees[index] })
            : undefined;
        fees.push(signed ? { ...fee, txHash: signed.hash, raw: signed.raw } : fee);
      }
      const { token, to, amountOrTokenId } = pendingTip.transfer;
      const tipTransfer = { token, to, amountOrTokenId: BigInt(amountOrTokenId) };
      const batchedFees = fees.filter(isBatched);
      const tipSigned = !sendTip
        ? undefined
        : batchSupport && batchedFees.length
          ? // the tip's transfer first: tipping/v1 tells the tip from a fee in the same transaction by its position
            await signBatch({
              rpcUrl,
              chainId: pendingTip.chainId,
              privateKey,
              transfers: [tipTransfer, ...batchedFees.map((fee) => getFeeTransfer(pendingTip, fee))],
              parentBinding,
              delegate: batchSupport === 'plain',
              nonce,
              fees: getFreshGasFees()?.tip,
            })
          : // fees priced for a batch are not those of a single transfer
            await signTransfer({ rpcUrl, privateKey, ...tipTransfer, parentBinding, nonce, fees: pendingTip.batch ? undefined : getFreshGasFees()?.tip });
      if (tipSigned && batchSupport) {
        // a batched fee is carried by the tip's transaction, which is the one the claim names for it
        for (const [index, fee] of fees.entries()) {
          if (isBatched(fee, index)) {
            fees[index] = { ...fee, txHash: tipSigned.hash };
          }
        }
      }
      // `mined` belongs to the tip being sent. Left true from an earlier tip on this comment, it would
      // publish this tip's reply at once, before its transaction is mined, and the community would
      // answer "not mined yet".
      if (tipSigned) {
        setMined(parentCid, false);
      }
      // the hashes are saved before the first broadcast: from then on the money may be gone
      // The last look before money moves again. The thread may have changed while the chain was read and
      // the transfers were signed, or since the tip was started and is now continued: a reply the community
      // would reject could not carry the claim. Nothing signed here was saved or sent.
      const offerBlock = useTipStore.getState().offerBlock[parentCid];
      if (offerBlock) {
        throw Error(`${offerBlock}. Nothing was sent.`);
      }
      pendingTip = { ...pendingTip, ...(pendingTip.fees && { fees }), ...(tipSigned && { txHash: tipSigned.hash, txRaw: tipSigned.raw }) };
      if (!setPendingTip(parentCid, pendingTip)) {
        throw Error("the tip could not be saved in this browser's storage, so nothing was sent");
      }
    }
    await broadcast(rpcUrl, parentCid, pendingTip);
  });

  const { txHash } = pendingTip;
  const fees = pendingTip.fees ?? [];
  if (!txHash || fees.some((fee) => !fee.txHash)) {
    return;
  }
  // every transaction a claim names needs the confirmations the community asks for on this chain
  const confirmations = Math.max(1, minConfirmations ?? pendingTip.confirmations ?? 1);
  const what = fees.length ? `the ${fees.length > 1 ? 'fees' : 'fee'} and the tip` : 'the tip';
  const waitForAll = async (depth: number) => {
    const [tipWait, ...feeWaits] = await Promise.all([
      toTransferWait(waitForTransaction(rpcUrl, txHash, getExpectedTipTransfer(pendingTip), depth)),
      ...fees.map((fee) => toTransferWait(waitForTransaction(rpcUrl, fee.txHash ?? txHash, getExpectedFeeTransfer(fee), depth))),
    ]);
    return getTipSettleOutcome(tipWait, feeWaits);
  };
  // First until each is mined, then until each is deep enough. A fee that reverted is known at once and
  // reported at once: it does not wait behind the depth of the others, which has no time limit.
  setStatus(parentCid, `waiting for ${what} to be mined...`);
  let outcome = await waitForAll(1);
  if (outcome.type === 'mined' && confirmations > 1) {
    setStatus(parentCid, `waiting for ${what} to have ${confirmations} confirmations...`);
    outcome = await waitForAll(confirmations);
  }
  // another tab may have sent a fee again while this one waited: its tip is not the one that was waited for
  if (!isSameTip(useTipStore.getState().pendingTips[parentCid], pendingTip)) {
    return;
  }
  if (outcome.type === 'tip-failed') {
    useTipStore.setState((state) => ({ tipFailed: { ...state.tipFailed, [parentCid]: true } }));
    throw Error(`the tip transaction failed (${outcome.error}), so there is nothing to claim. Forget this tip.`);
  }
  if (outcome.type === 'fee-failed') {
    useTipStore.setState((state) => getFlowAfterSettle(state, parentCid, pendingTip, 'fee-failed'));
    throw Error(`a fee transaction failed (${outcome.error}). The tip was sent, send the fee again to claim it.`);
  }
  useTipStore.setState((state) => ({ ...getFlowAfterSettle(state, parentCid, pendingTip, 'mined'), minedDepth: { ...state.minedDepth, [parentCid]: confirmations } }));
};

// A tip one of whose fees failed after the tip was sent: pays each failed fee again, to the same
// recipient and with the same parent binding, records its hash in place of the failed one, and carries on.
const resendFee = async (account: Account | undefined, parentCid: string, minConfirmations?: number): Promise<void> => {
  const pendingTip = useTipStore.getState().pendingTips[parentCid];
  if (!pendingTip?.fees?.length || !pendingTip.txHash) {
    return;
  }
  const rpcUrl = await getPendingTipRpc(account, pendingTip);
  const { privateKey, address } = getSigningWallet(account, pendingTip);
  // Which fees failed is asked of the chain, not remembered: a fee that was mined and stands is not paid twice.
  setStatus(parentCid, 'checking which fee failed...');
  const failed = new Set<number>();
  for (const [index, fee] of pendingTip.fees.entries()) {
    if (!fee.txHash) {
      continue;
    }
    // A fee that was replaced or left the chain is not found any more, and waiting for it would only time
    // out. It is sent again once its nonce is known to be taken; until then "continue" waits for it.
    if (!(await isSeen(rpcUrl, fee.txHash))) {
      if (fee.raw && (await isTransferDead(rpcUrl, { hash: fee.txHash as Hash, raw: fee.raw as Hex }, address))) {
        failed.add(index);
        continue;
      }
      setFeeFailed(parentCid, false);
      throw Error('a fee transaction is not on the chain and may still be mined. Continue to wait for it or send it again.');
    }
    const wait = await toTransferWait(waitForTransaction(rpcUrl, fee.txHash, getExpectedFeeTransfer(fee)));
    if (!wait.ok) {
      failed.add(index);
    }
  }
  if (failed.size) {
    setStatus(parentCid, 'sending the fee again...');
    await withSendLock(async () => {
      // another tab may have sent the fee again while the chain was asked
      if (!isSameTip(useTipStore.getState().pendingTips[parentCid], pendingTip)) {
        throw Error('this tip was changed in another tab. Continue from there.');
      }
      // a fee paid for a reply the community would now reject buys nothing
      const offerBlock = useTipStore.getState().offerBlock[parentCid];
      if (offerBlock) {
        throw Error(`${offerBlock}. The fee was not sent again.`);
      }
      let nonce = await getNextNonce(rpcUrl, address, pendingTip);
      const fees: PendingFee[] = [];
      for (const [index, fee] of (pendingTip.fees ?? []).entries()) {
        const signed = failed.has(index)
          ? await signTransfer({ rpcUrl, privateKey, ...getFeeTransfer(pendingTip, fee), parentBinding: getParentBindingSuffix(parentCid), nonce: nonce++ })
          : undefined;
        fees.push(signed ? { ...fee, txHash: signed.hash, raw: signed.raw } : fee);
      }
      setMined(parentCid, false);
      const resent = { ...pendingTip, fees };
      if (!useTipStore.getState().setPendingTip(parentCid, resent)) {
        throw Error("the fee could not be saved in this browser's storage, so nothing was sent");
      }
      // the failed fee is replaced: if the replacement's broadcast fails or its answer is lost, what is
      // offered is to continue with it, not to pay it a third time
      setFeeFailed(parentCid, false);
      await broadcast(rpcUrl, parentCid, resent);
    });
  }
  await settle(account, parentCid, minConfirmations);
};

// how long the gas fees of a simulation are signed with: about two blocks of a rising base fee on mainnet
const maxGasFeesAgeMs = 30_000;

interface SendTipOptions {
  token: TipToken;
  // base units for native and erc20, the token id for erc721
  amountOrTokenId: bigint;
  content: string;
}

const formatAmount = (amount: bigint, decimals: number | undefined, symbol: string): string =>
  decimals === undefined ? `${amount} base units of ${symbol}` : `${formatTokenAmount(amount, decimals)} ${symbol}`;

const start = async (
  account: Account | undefined,
  comment: Comment,
  config: TippingConfig,
  { token, amountOrTokenId, content }: SendTipOptions,
  // why no tip is offered on the comment right now, read again just before anything is sent
  getOfferBlock: () => string | undefined,
): Promise<void> => {
  const parentCid: string = comment.cid;
  const { chainId } = token;
  const offerBlock = getOfferBlock();
  if (offerBlock) {
    throw Error(offerBlock);
  }
  if (token.type !== 'erc721') {
    const amountError = getTipAmountError(token, amountOrTokenId);
    if (amountError) {
      throw Error(amountError);
    }
  }
  const rpcUrl = getTippingRpcUrl(chainId, account?.chainProviders);
  if (!rpcUrl) {
    throw Error(`no RPC url for chain id ${chainId}, set one in settings`);
  }
  const tipperKeyAddress = typeof account?.signer?.publicKey === 'string' ? getKeyAddressFromPublicKey(account.signer.publicKey) : undefined;
  // a community rejects a publication that carries a wallet entry with an invalid proof, and the reply could not carry the claim
  const invalidWalletKey = getInvalidWalletKey(account?.author?.wallets, tipperKeyAddress);
  if (invalidWalletKey !== undefined) {
    throw Error(`your wallet "${invalidWalletKey}" has an invalid proof, and a community rejects a reply that carries it. Sign it again or remove it in settings.`);
  }
  // before anything is read or sent: the RPC must be on the chain the token names
  setStatus(parentCid, 'checking the RPC...');
  await ensureRpcChainId(rpcUrl, chainId);

  const inAppWallet = getInAppWallet(account);
  if (!inAppWallet) {
    throw Error('this account has no in-app wallet');
  }
  // the same signing key is the same author, whatever wallets either of its comments proved
  if (tipperKeyAddress && tipperKeyAddress === getPartyKeyAddress(comment)) {
    throw Error("can't tip yourself");
  }

  // before paying an address, the proof that the author controls it is verified here. The author's
  // `eth` entry is paid if it verifies, otherwise their first proven entry by key.
  setStatus(parentCid, 'verifying the recipient wallet...');
  // Not a wallet the tipper has proven as well, the in-app wallet included, which is proven before the
  // reply is published, and not one that receives a fee of this token: tipping/v1 rejects a tip to either.
  const tipperAddresses = await getProvenWalletAddresses({ author: account?.author, signature: { publicKey: account?.signer?.publicKey } });
  const { address: to, feeRecipientLeftOut } = await getTipRecipient(
    comment,
    { tipperAddresses: [...tipperAddresses, inAppWallet.address], feeRecipients: token.fees.map((fee) => fee.recipient) },
    undefined,
    config.community,
  );
  const leftOutText = "a wallet this author proved receives a fee of this token, and a tip can't be paid to a fee's recipient";
  if (!to) {
    throw Error(
      feeRecipientLeftOut
        ? `can't tip this author in this token: ${leftOutText}`
        : "can't tip this author: they have not published a wallet with a valid proof that is not also yours",
    );
  }

  setStatus(parentCid, 'reading the chain...');
  const nativeToken = { chainId, type: 'native' as const };
  const fees = getOwedFees(token, token.type === 'erc721' ? 0n : amountOrTokenId).map((fee) => ({
    ...fee,
    asset: fee.token ? { chainId, type: 'erc20' as const, address: fee.token } : nativeToken,
  }));
  // what the wallet has to hold of each coin or token: the tip, every fee on top of it, and later the gas
  const spends = new Map<string, { asset: { chainId: number; type: TipTokenType; address?: string }; amount: bigint }>();
  const spend = (asset: { chainId: number; type: TipTokenType; address?: string }, amount: bigint) =>
    spends.set(getTokenKey(asset), { asset, amount: (spends.get(getTokenKey(asset))?.amount ?? 0n) + amount });
  if (token.type !== 'erc721') {
    spend(token, amountOrTokenId);
  }
  for (const fee of fees) {
    spend(fee.asset, fee.amount);
  }
  const checkBalances = async (needs: string) => {
    for (const { asset, amount } of spends.values()) {
      const [balance, info] = await Promise.all([getBalance(rpcUrl, asset, inAppWallet.address), getTokenInfo(rpcUrl, asset)]);
      if (balance < amount) {
        throw Error(`the in-app wallet holds ${formatAmount(balance, info.decimals, info.symbol)}, ${needs} ${formatAmount(amount, info.decimals, info.symbol)}`);
      }
    }
  };
  await checkBalances('this tip and its fees need');

  const tokenInfo = await getTokenInfo(rpcUrl, token);
  const tipText = token.type === 'erc721' ? `${tokenInfo.symbol} #${amountOrTokenId}` : formatAmount(amountOrTokenId, tokenInfo.decimals, tokenInfo.symbol);
  // every fee is shown with the address it goes to, and called burned only when that is a burn address
  const feeTexts = await Promise.all(
    fees.map(async (fee) => {
      const info = await getTokenInfo(rpcUrl, fee.asset);
      return `\nplus a fee of ${formatAmount(fee.amount, info.decimals, info.symbol)} to ${fee.recipient}${isBurnAddress(fee.recipient) ? ', which burns it' : ''}`;
    }),
  );
  // Every transaction is simulated before any is sent, with the parent binding in place: a receiver
  // with code, or a token contract that rejects trailing calldata, makes one revert, and this shows it
  // before any money moves. Each simulation runs against the balance as it is now, so the native coin
  // needed for all of them, with their gas, is checked together below.
  setStatus(parentCid, 'simulating the transactions...');
  const parentBinding = getParentBindingSuffix(parentCid);
  const simulateFee = (fee: (typeof fees)[number]) =>
    simulateTransfer({ rpcUrl, privateKey: inAppWallet.privateKey, token: fee.asset, to: fee.recipient, amountOrTokenId: fee.amount, parentBinding });
  // Each transfer on its own first, whether or not it is batched below: this is where a token that returns
  // false, an NFT the wallet does not own and a token that takes a cut are refused. A batch only fails when
  // an inner call reverts, so it would let those through and pay the fees for a tip that moved nothing.
  const [tipCheck, ...feeChecks] = await Promise.all([
    simulateTransfer({ rpcUrl, privateKey: inAppWallet.privateKey, token, to, amountOrTokenId, parentBinding }),
    ...fees.map(simulateFee),
  ]);
  // A token tip and its token fees can go in one transaction, which the wallet sends to itself: one
  // signature and one wait in place of up to three. Coin moved inside a batch is not a tip or a fee under
  // tipping/v1, so a native tip and a native fee always stay direct sends. Where the chain or the wallet
  // does not take the batch, each transfer is sent on its own, as before.
  const isTokenFee = (fee: (typeof fees)[number]) => token.type !== 'native' && fee.token !== undefined;
  const batchSupport = fees.some(isTokenFee) ? await getBatchSupport(rpcUrl, chainId, inAppWallet.address).catch(() => undefined) : undefined;
  const batchSimulation = batchSupport
    ? await simulateBatch({
        rpcUrl,
        chainId,
        privateKey: inAppWallet.privateKey,
        transfers: [{ token, to, amountOrTokenId }, ...fees.filter(isTokenFee).map((fee) => ({ token: fee.asset, to: fee.recipient, amountOrTokenId: fee.amount }))],
        parentBinding,
        delegate: batchSupport === 'plain',
      }).catch(() => undefined)
    : undefined;
  const isBatched = (fee: (typeof fees)[number]) => Boolean(batchSimulation) && isTokenFee(fee);
  // what is sent, and so what the gas is counted for: the batch in place of the transfers it carries
  const tipSimulation = batchSimulation ?? tipCheck;
  const feeSimulations = fees.map((fee, index) => (isBatched(fee) ? undefined : feeChecks[index]));
  const simulatedAt = Date.now();
  spend(
    nativeToken,
    [tipSimulation, ...feeSimulations].reduce((gasCost, simulation) => gasCost + (simulation ? simulation.gas * simulation.gasPrice : 0n), 0n),
  );
  const batchText = !batchSimulation
    ? ''
    : `\n\nthe tip and its token ${fees.filter(isTokenFee).length > 1 ? 'fees go' : 'fee goes'} in one transaction${
        batchSupport === 'plain'
          ? `. To send it, the in-app wallet becomes a delegated account (EIP-7702) that runs Simple7702Account (${batchImplementation}), and stays one. A delegated account sends one transaction at a time, each mined before the next`
          : ''
      }`;
  await checkBalances('the transfers and their gas need about');

  const confirmed = window.confirm(
    `send ${tipText} to ${to}${feeTexts.join('')}${feeRecipientLeftOut ? `\n\nnote: ${leftOutText}, so another wallet of theirs is paid` : ''}${batchText}\n\non chain id ${chainId} (${rpcUrl})\nfrom the in-app wallet ${inAppWallet.address}\n\nthis moves real funds and can't be undone.`,
  );
  if (!confirmed) {
    return;
  }
  // The tip is paid before the reply is published, and the thread may have changed while the chain was
  // read and the user decided: a reply the community would now reject could not carry the claim.
  const lateOfferBlock = getOfferBlock();
  if (lateOfferBlock) {
    throw Error(`${lateOfferBlock}. Nothing was sent.`);
  }

  // the tip's sender must be a wallet this account has proven
  setStatus(parentCid, 'linking the in-app wallet...');
  await ensureInAppWallet(account);

  // `mined`, `feeFailed` and `accepted` describe the previous record on this comment, not the one about to
  // be saved. Left over, they show recovery text for a tip nothing was signed for, or hide its resend controls.
  const resetFlags = <T extends Record<string, boolean | undefined>>(flags: T): T => ({ ...flags, [parentCid]: false });
  const confirmations = config.minConfirmations[chainId] ?? 1;
  const saved = useTipStore.getState().setPendingTip(parentCid, {
    accountId: account?.id,
    senderAddress: inAppWallet.address,
    communityAddress: comment.communityAddress,
    parentCid,
    postCid: comment.postCid || parentCid,
    content: content.trim() || 'tip',
    chainId,
    transfer: { token: { chainId, type: token.type, address: token.address }, to, amountOrTokenId: String(amountOrTokenId) },
    fees: fees.map((fee) => ({ recipient: fee.recipient, token: fee.token, amount: String(fee.amount), ...(isBatched(fee) && { batched: true }) })),
    confirmations,
    ...(batchSimulation && { batch: true }),
  });
  if (!saved) {
    throw Error("the tip could not be saved in this browser's storage, so nothing was sent");
  }
  useTipStore.setState((state) => ({
    mined: resetFlags(state.mined),
    feeFailed: resetFlags(state.feeFailed),
    tipFailed: resetFlags(state.tipFailed),
    accepted: resetFlags(state.accepted),
  }));
  await settle(account, parentCid, confirmations, { tip: tipSimulation.fees, fees: feeSimulations.map((simulation) => simulation?.fees), readAt: simulatedAt });
};

// a tip's reply is published once on its own; after a failed publish it is the user's call
const publishedTxHashes = new Set<string>();

// Publishing a claim is started by the effect below when the transfers are mined, and by the "publish
// the tip reply again" button, which is on screen at the same time. One at a time per tip: a second
// call before the first returns would send the claim twice.
const publishing = new Set<string>();
const publishOnce = async (txHash: string, publish: () => Promise<unknown>): Promise<void> => {
  if (publishing.has(txHash)) {
    return;
  }
  publishing.add(txHash);
  // whoever starts it, the effect must not start it again: it runs after the click, whose call may already have returned
  publishedTxHashes.add(txHash);
  // before it goes out: a page closed in the middle then offers to publish again and does not do it unasked
  setClaimPublished(txHash, true);
  try {
    await publish();
  } catch (error) {
    // it did not go out, so a reload may publish it
    setClaimPublished(txHash, false);
    throw error;
  } finally {
    publishing.delete(txHash);
  }
};

interface UseTipResult {
  pendingTip: PendingTip | undefined;
  status: string | undefined;
  error: string | undefined;
  // the transfers are mined and the reply is being, or can be, published
  mined: boolean;
  // the tip is out but one of its fees failed: resendFee pays it again
  feeFailed: boolean;
  // the reply was accepted and only the record is left to forget
  accepted: boolean;
  claimPublished: boolean;
  // started by another account than the active one, which can neither continue nor forget it
  otherAccount: boolean;
  resendFee: () => Promise<void>;
  sendTip: (options: SendTipOptions) => Promise<void>;
  // picks a tip up again after a reload or a failure: waits, pays the unpaid fees, publishes the reply
  resumeTip: () => Promise<void>;
  // forgets the claim. The transfer itself can't be taken back.
  discardTip: () => Promise<void>;
}

// Tipping the author of a comment: the transfer of each fee and the tip transfer, then a reply that claims
// them. `offerBlock` is why no tip is offered on the comment, where the caller knows of a reason.
const useTip = (comment: Comment | undefined, config: TippingConfig | undefined, offerBlock?: string): UseTipResult => {
  const account = useAccount();
  const parentCid: string | undefined = comment?.cid;
  const pendingTip = useTipStore((state) => (parentCid ? state.pendingTips[parentCid] : undefined));
  const status = useTipStore((state) => (parentCid ? state.status[parentCid] : undefined));
  const error = useTipStore((state) => (parentCid ? state.error[parentCid] : undefined));
  const minedDepth = useTipStore((state) => (parentCid ? (state.minedDepth[parentCid] ?? 1) : 1));
  const minedOnce = useTipStore((state) => Boolean(parentCid && state.mined[parentCid]));
  const feeFailed = useTipStore((state) => Boolean(parentCid && state.feeFailed[parentCid]));
  const acceptedHere = useTipStore((state) => Boolean(parentCid && state.accepted[parentCid]));
  // The replies the tipped comment's own pages hold, as the community signed them. One whose update carries
  // a tip record of this transaction is this tip's reply, accepted: that is known from the community,
  // whatever this browser's storage kept, so a record that could not be deleted, and whose published mark
  // could not be written, is not published again.
  // They are read from the tipped comment and not from the account's own comments or by their cid: the
  // account's copy of a reply, which is also what a lookup by its cid returns, has no signed update.
  const recordedTxHash = pendingTip?.txHash?.toLowerCase();
  const parentInStore: Comment | undefined = useComment(parentCid && recordedTxHash ? { commentCid: parentCid, onlyIfCached: true } : undefined);
  const pageReplies: Comment[] = Object.values((parentInStore?.replies?.pages ?? {}) as Record<string, { comments?: Comment[] } | undefined>).flatMap(
    (page) => page?.comments ?? [],
  );
  // The record is read from the community's signed update and from nowhere else, and the reply is validated
  // before it is believed: its cid, the author's signature and the community's signature on the update. An
  // update a peer made up would otherwise hold back the real claim and show the tip as accepted.
  const recordedReply: Comment | undefined = recordedTxHash
    ? pageReplies.find((reply: Comment | undefined) => {
        const update = reply?.raw?.commentUpdate;
        const signedPropertyNames: unknown = update?.signature?.signedPropertyNames;
        return Array.isArray(signedPropertyNames) && signedPropertyNames.includes('tip') && getTip({ tip: update.tip })?.txHash === recordedTxHash;
      })
    : undefined;
  // Only a verdict counts: the hook reports a comment as valid until it has one.
  const { valid: recordedReplyValid, state: recordedReplyState } = useValidateComment(recordedReply ? { comment: recordedReply, validateReplies: false } : undefined);
  const recorded = Boolean(recordedReply && recordedReplyValid && recordedReplyState === 'succeeded');
  const accepted = acceptedHere || recorded;
  const publishedClaims = useTipStore((state) => state.publishedClaims);
  const otherAccount = Boolean(pendingTip?.accountId && pendingTip.accountId !== account?.id);
  // what the community asks for now, on the chain of the tip in progress
  const minConfirmations = pendingTip && config ? (config.minConfirmations[pendingTip.chainId] ?? 1) : undefined;
  // Mined, and as deep as the community asks for now: it can raise the number while a wait runs, and a
  // claim published at the depth it asked for before would be rejected. The tip is then continued, which
  // waits for the rest.
  const mined = minedOnce && (minConfirmations === undefined || minedDepth >= minConfirmations);
  // Sending takes a while, and asks the user to confirm in between: every step that sends reads the reason
  // as it is then, not as it was when the click was handled.
  useEffect(() => {
    if (parentCid) {
      useTipStore.setState((state) => (state.offerBlock[parentCid] === offerBlock ? state : { offerBlock: { ...state.offerBlock, [parentCid]: offerBlock } }));
    }
  }, [parentCid, offerBlock]);

  const publishCommentOptions = useMemo((): PublishCommentOptions | undefined => {
    // the challenge index comes from the community's current challenges, so a tip resumed after a
    // reload waits for the community to load instead of guessing the key
    // the claim is published by the account that sent the tip
    if (!pendingTip?.txHash || !mined || recorded || !config || (pendingTip.accountId && pendingTip.accountId !== account?.id)) {
      return undefined;
    }
    const { parentCid, txHash } = pendingTip;
    // the claim names the transaction of every fee the tip owes, by the fee's recipient
    const feeTxHashes: Record<string, string> = {};
    for (const fee of pendingTip.fees ?? []) {
      if (!fee.txHash) {
        return undefined;
      }
      feeTxHashes[fee.recipient] = fee.txHash;
    }
    let claim: ReturnType<typeof getTipClaimPublishOptions>;
    try {
      claim = getTipClaimPublishOptions(buildTipClaim(pendingTip.chainId, txHash, feeTxHashes), config.challengeIndex);
    } catch {
      // a stored record that no claim can be built from: a throw here would blank the view
      return undefined;
    }
    return {
      communityAddress: pendingTip.communityAddress,
      parentCid,
      postCid: pendingTip.postCid,
      content: pendingTip.content,
      ...claim,
      onChallengeVerification: (challengeVerification: ChallengeVerification, publication?: Comment) => {
        if (challengeVerification?.challengeSuccess === true) {
          // accepted: the claim is published, nothing is left to lose. A newer tip on the same
          // comment keeps its own record.
          const cleared = useTipStore.getState().pendingTips[parentCid]?.txHash !== txHash || useTipStore.getState().setPendingTip(parentCid, undefined);
          if (cleared) {
            setClaimPublished(txHash, false);
          } else {
            // the record stays, and a reload would publish its claim again: say it was accepted
            useTipStore.setState((state) => ({ accepted: { ...state.accepted, [parentCid]: true } }));
            setError(
              parentCid,
              "the community accepted the tip reply, but this browser's storage refused to delete the tip's record. Forget this tip: publishing it again would send a second reply.",
            );
          }
        } else {
          setClaimPublished(txHash, false);
          setError(parentCid, 'the community did not accept the tip reply. The transfer stays valid, so the reply can be published again.');
        }
        alertChallengeVerificationFailed(challengeVerification, publication);
      },
      onError: (error: Error) => {
        console.warn(error);
        setClaimPublished(txHash, false);
        setError(parentCid, getErrorMessage(error));
      },
    };
  }, [pendingTip, mined, recorded, config, account?.id]);

  // cancelling a further challenge removes the reply without an error or a verification, and the
  // paid tip would wait for a reply that is never published again
  const abandonedTxHash = pendingTip?.txHash;
  const onAbandon = useMemo(
    () =>
      parentCid
        ? () => {
            if (abandonedTxHash) {
              setClaimPublished(abandonedTxHash, false);
            }
            setError(parentCid, 'the tip reply was cancelled. The transfer stays valid, so the reply can be published again.');
          }
        : undefined,
    [parentCid, abandonedTxHash],
  );
  const { publishComment } = usePublishCommentWithAbandon(publishCommentOptions, comment, onAbandon);

  // Publishing is an effect and not the end of the click handler because the publish function only
  // exists for options from a previous render, and the claim in those options is known only once
  // the transfers are mined. It also lets a tip that was mined while this comment was off screen
  // publish when the comment is shown again.
  const txHash = publishCommentOptions ? pendingTip?.txHash : undefined;
  useEffect(() => {
    if (!txHash || !shouldPublishClaim(txHash, publishedTxHashes, publishedClaims)) {
      return;
    }
    publishOnce(txHash, publishComment).catch((error: unknown) => {
      console.warn(error);
      if (parentCid) {
        setError(parentCid, getErrorMessage(error));
      }
    });
  }, [txHash, publishComment, parentCid, publishedClaims]);

  return {
    pendingTip,
    status,
    error,
    mined,
    feeFailed,
    accepted,
    // its reply went out before this page loaded and no verdict is known: it is not published again unasked. One this page is publishing is waited for.
    claimPublished: Boolean(pendingTip?.txHash && publishedClaims.includes(pendingTip.txHash) && !publishedTxHashes.has(pendingTip.txHash)),
    otherAccount,
    resendFee: async () => {
      if (parentCid) {
        await run(parentCid, () => resendFee(account, parentCid, minConfirmations));
      }
    },
    sendTip: async (options) => {
      if (comment?.cid && config) {
        await run(comment.cid, () => start(account, comment, config, options, () => useTipStore.getState().offerBlock[comment.cid]));
      }
    },
    resumeTip: async () => {
      if (!parentCid) {
        return;
      }
      if (publishCommentOptions) {
        setError(parentCid, undefined);
        await publishOnce(pendingTip?.txHash ?? parentCid, publishComment).catch((error: unknown) => setError(parentCid, getErrorMessage(error)));
      } else {
        await run(parentCid, () => settle(account, parentCid, minConfirmations));
      }
    },
    discardTip: async () => {
      if (!parentCid || otherAccount) {
        return;
      }
      const discard = async () => {
        // a tip signed behind this one waits for this one's nonces
        // every nonce a signed transaction uses: its own, and for a first batch the one its authorization takes
        const getNonces = (tip: PendingTip) =>
          getTransactions(tip).flatMap(({ raw }) =>
            raw ? Array.from({ length: getNonceAfter(raw) - getSignedNonce(raw) }, (_, index) => getSignedNonce(raw) + index) : [],
          );
        const stored = useTipStore.getState().pendingTips[parentCid];
        const related = stored ? await getTipsSharingNonces(stored, Object.values(readStoredPendingTips())) : [];
        const otherTips = related.filter((other) => other.parentCid !== parentCid).map(getNonces);
        // Mined, whether it went through or not: a reverted tip and a failed fee have spent their nonces too.
        // What this page saw is lost on a reload, so the chain is asked where it can be: a tip mined long ago
        // must not be held back, least of all where it can't be continued.
        const signedHashes = stored ? getTransactions(stored).flatMap(({ hash, raw }) => (hash && raw ? [hash] : [])) : [];
        const rpcUrl = stored ? getTippingRpcUrl(stored.chainId, account?.chainProviders) : undefined;
        const settled =
          minedOnce ||
          feeFailed ||
          Boolean(useTipStore.getState().tipFailed[parentCid]) ||
          Boolean(rpcUrl && signedHashes.length && otherTips.length && (await areAllMined(rpcUrl, signedHashes).catch(() => false)));
        const discardBlock = stored && !accepted ? getDiscardBlock(getNonces(stored), otherTips, settled) : undefined;
        if (discardBlock) {
          setError(parentCid, discardBlock);
          return;
        }
        const forgottenTxHash = stored?.txHash;
        const forgotten = useTipStore.getState().setPendingTip(parentCid, undefined);
        if (forgotten && forgottenTxHash) {
          setClaimPublished(forgottenTxHash, false);
        }
        // a record the browser would not delete stays, with what is known about it: an accepted tip is still accepted
        useTipStore.setState((state) =>
          forgotten
            ? {
                mined: { ...state.mined, [parentCid]: false },
                feeFailed: { ...state.feeFailed, [parentCid]: false },
                tipFailed: { ...state.tipFailed, [parentCid]: false },
                accepted: { ...state.accepted, [parentCid]: false },
                error: { ...state.error, [parentCid]: undefined },
              }
            : { error: { ...state.error, [parentCid]: "this browser's storage refused to delete the tip's record, so it was kept" } },
        );
      };
      // Under the tip's own lock, as a send is: forgotten in one tab while another tab is sending it, the
      // record would be written back and paid, or the transfer would go out with no record to claim it with.
      try {
        await withTipLock(parentCid, discard);
      } catch (error) {
        setError(parentCid, getErrorMessage(error));
      }
    },
  };
};

// cheap enough for every comment in a thread: one store read, no publish machinery
export const useHasPendingTip = (parentCid: string | undefined): boolean => useTipStore((state) => Boolean(parentCid && state.pendingTips[parentCid]));

export default useTip;
