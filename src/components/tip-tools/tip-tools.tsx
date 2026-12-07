import { Fragment, Suspense, use, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAccount, useComment } from '@bitsocial/bitsocial-react-hooks';
import type { Comment, Community } from '@bitsocial/bitsocial-react-hooks';
import {
  formatTokenAmount,
  getDecimalsInputIssue,
  getParentBindingSuffix,
  getProvenWalletAddresses,
  getOwedFees,
  getSharedTransactionClaims,
  getTip,
  getTipAmountError,
  getTipReplies,
  getTokenKey,
  getTipCheck,
  getTipCheckError,
  getTipRecipientWallets,
  isBurnAddress,
  parseTokenAmount,
  walletSignatureType,
} from '../../lib/tipping';
import type { Tip, TipToken, TipTokenType, TippingConfig } from '../../lib/tipping';
import { withLatestTip, withSignedRecords } from '../../lib/tipping-comment';
import { checkTipOnChain, getBalanceOnce, getTokenInfo } from '../../lib/tipping-chain';
import type { OnChainTipResult } from '../../lib/tipping-chain';
import { getOnChainFactsError, getTipErrorReport, getTipResultKey } from '../../lib/tipping-verification';
import type { TipVerification } from '../../lib/tipping-verification';
import { getInAppWallet } from '../../hooks/use-in-app-wallet';
import useTip, { useHasPendingTip } from '../../hooks/use-tip';
import useTipOfferBlock from '../../hooks/use-tip-offer';
import { useTipCommunity } from '../../hooks/use-tipping-config';
import { recheckTip, useTipVerification, useVerifiedTipTotals } from '../../hooks/use-tip-verification';
import { useTippingRpcUrl } from '../../hooks/use-tipping-settings';
import styles from './tip-tools.module.css';

interface TokenAmountProps {
  chainId: number;
  type: TipTokenType;
  // the token contract; undefined for native
  address?: string;
  // base units; undefined shows the symbol alone
  amount?: bigint;
}

// reads the token's symbol and decimals from the chain, and suspends until it has them
const LoadedTokenAmount = ({ chainId, type, address, amount }: TokenAmountProps) => {
  const rpcUrl = useTippingRpcUrl(chainId);
  const { symbol, decimals } = use(getTokenInfo(rpcUrl, { chainId, type, address }));
  if (amount === undefined) {
    return <>{symbol}</>;
  }
  return <>{decimals === undefined ? `${amount} base units of ${symbol}` : `${formatTokenAmount(amount, decimals)} ${symbol}`}</>;
};

// '1.5 USDC'. Until the token's contract answers, the amount is shown in base units.
export const TokenAmount = (props: TokenAmountProps) => (
  <Suspense fallback={props.amount === undefined ? '...' : `${props.amount} base units`}>
    <LoadedTokenAmount {...props} />
  </Suspense>
);

// the click on a row selects it for the inspector
const stopPropagation = (event: MouseEvent) => event.stopPropagation();

interface TipVerificationNoteProps {
  // a tip that is not verified, or not yet
  verification: Exclude<TipVerification, { status: 'verified' }>;
}

// Why a claimed tip is not shown as one: no RPC is set for its chain, or its check failed. It shows
// no amount, as nothing about the tip is established.
export const TipVerificationNote = ({ verification }: TipVerificationNoteProps) => {
  const [copied, setCopied] = useState(false);
  if (verification.status === 'shared') {
    return (
      <span className={styles.dim} title='one payment backs one tip: when the verified tips of two replies name the same transaction, neither is counted'>
        shares a transaction with another reply's tip
      </span>
    );
  }
  if (verification.status === 'no-rpc') {
    return (
      <span className={styles.dim} onClick={stopPropagation}>
        claims a tip on chain {verification.tip.chainId} · <Link to='/settings'>set an RPC to verify</Link>
      </span>
    );
  }
  const copy = () =>
    navigator.clipboard.writeText(getTipErrorReport(verification)).then(
      () => setCopied(true),
      () => {},
    );
  return (
    <span className={styles.note} onClick={stopPropagation}>
      <span className={styles.error}>tip failed check: {verification.error}</span>
      <button type='button' className={styles.linkButton} onClick={copy}>
        {copied ? 'copied' : 'copy error'}
      </button>
      {/* the offline check reads only the two comments, and asking again gives the same answer */}
      {(verification.onChain || verification.rpcError) && (
        <button type='button' className={styles.linkButton} onClick={() => recheckTip(verification.resultKey)}>
          recheck
        </button>
      )}
    </span>
  );
};

// shown while a tip's wallet proofs and its transaction are being checked
export const TipChecking = () => <span className={styles.dim}>checking tip…</span>;

interface TipLineProps {
  comment?: Comment;
  // the live version of the comment, where one has arrived
  updatedComment?: Comment;
  // the other replies to the same comment whose tip names one of this one's transactions, from getTipRivals
  rivals?: Comment[];
}

interface VerifiedTipLineProps {
  comment: Comment;
  rivals?: Comment[];
}

// what a tip paid on top, each fee with the address it went to. A fee is called burned only when that
// address is a burn address: nothing else in a record shows who controls an address.
const getFeesTitle = (tip: Tip): string =>
  tip.fees.map((fee) => `, fee of ${fee.amount} base units to ${fee.recipient}${isBurnAddress(fee.recipient) ? ' (burned)' : ''} in ${fee.txHash}`).join('');

// suspends while the tip is checked: the two wallet proofs behind it, then its transactions on its chain
const VerifiedTipLine = ({ comment, rivals }: VerifiedTipLineProps) => {
  // a record is judged by the contract it names, whatever the community publishes now
  const community = useTipCommunity(comment.communityAddress);
  // the tipped comment, whose author's wallet the tip must have been sent to. Not fetched: a tip
  // whose parent is not loaded can't be verified, so it is not shown.
  const parent: Comment = useComment({ commentCid: comment.parentCid, onlyIfCached: true });
  // the account's own reply comes without its signed records, and is read from the tipped comment's pages
  const signedComment = withSignedRecords(comment, parent);
  // The replies that name one of its transactions are replies to the same comment, and are read the same
  // way: one left without its records could not verify, and this tip would then show as the only one.
  const signedRivals = rivals?.flatMap((rival) => withSignedRecords(rival, parent) ?? []);
  const verification = use(useTipVerification(community ? signedComment : undefined, parent, community, signedRivals));
  if (!verification) {
    return null;
  }
  if (verification.status !== 'verified') {
    // a tip whose wallet proofs don't verify stays unshown. One that only the chain can settle says so.
    return verification.status === 'failed' && !verification.onChain && !verification.rpcError ? null : <TipVerificationNote verification={verification} />;
  }
  const { tip } = verification;
  return (
    <span className={styles.tip} title={`tip ${tip.txHash} on chain id ${tip.chainId} from ${tip.from} to ${tip.to}${getFeesTitle(tip)}`}>
      tipped <TokenAmount chainId={tip.chainId} type={tip.type} address={tip.token} amount={tip.amount} />
      {tip.tokenId !== undefined && ` #${tip.tokenId}`}
    </span>
  );
};

// The tip a reply carries, as the community wrote it to the comment update. Shown only once the
// tipper's and the tipped author's wallet proofs verify and are the tip's sender and receiver, and
// its transactions, the tip's and each fee's, are found on its chain to carry what the record says.
export const TipLine = ({ comment, updatedComment, rivals }: TipLineProps) => {
  const latest = withLatestTip(comment, updatedComment);
  // most replies carry no tip, and those mount nothing
  if (!latest || !getTip(latest)) {
    return null;
  }
  return (
    <Suspense fallback={<TipChecking />}>
      <VerifiedTipLine comment={latest} rivals={rivals} />
    </Suspense>
  );
};

interface TipTotalsProps {
  comment?: Comment;
  replies?: (Comment | undefined)[];
  // the live version of each reply, by the same index, where one has arrived
  updatedReplies?: (Comment | undefined)[];
}

interface VerifiedTipTotalsProps {
  comment: Comment;
  replies: (Comment | undefined)[];
}

interface TipRowProps {
  // the loaded community, whose signature the two comments are validated against
  community?: Community;
  comment: Comment;
  reply: Comment;
  tip: Tip;
  // the other replies whose tip names one of its transactions: once one verifies, neither is in the totals
  rivals?: Comment[];
}

// The offline check of one tip. Suspends while the wallet proofs are being checked.
const useTipCheckResult = (comment: Comment, reply: Comment, community?: Community) => {
  const check = use(getTipCheck(reply, comment, community));
  return { check, error: check ? getTipCheckError(check) : undefined };
};

// whether the tip is in the totals: the same verification that decides whether it is shown
const TipStatus = ({ community, comment, reply, rivals }: Omit<TipRowProps, 'tip'>) => {
  const verification = use(useTipVerification(reply, comment, community, rivals));
  if (!verification) {
    return <span className={styles.error}>unverified</span>;
  }
  return verification.status === 'verified' ? <span className={styles.dim}>verified</span> : <TipVerificationNote verification={verification} />;
};

const yesNo = (value: boolean): string => (value ? 'yes' : 'no');

const TipCheckDetails = ({ community, comment, reply }: Omit<TipRowProps, 'tip' | 'rivals'>) => {
  const { check, error } = useTipCheckResult(comment, reply, community);
  if (!check) {
    return null;
  }
  return (
    <>
      <dd className={error ? styles.error : undefined}>{error ? `wallet check failed: ${error}` : 'wallet-checked'}</dd>
      <dt>checked</dt>
      <dd>
        reply to the tipped comment: {yesNo(check.isReplyToParent)}; signed by another key than the tipped comment: {yesNo(check.differentAuthors)}; sender is a wallet
        the tipper proved: {yesNo(check.senderProven)}; receiver is a wallet the tipped author proved and the tipper did not: {yesNo(check.receiverProven)}. The wallet
        proofs are checked in this client, and show whose the two wallets are, not that anything was paid. A tip is shown and counted once its transactions are found on
        its chain; the lookup below shows the result for the tip and for each fee.
      </dd>
    </>
  );
};

type OnChainState = { status: 'idle' } | { status: 'checking' } | { status: 'done'; result: OnChainTipResult } | { status: 'error'; message: string };

// Looks the tip's and its fees' transactions up through the RPC set for the chain, and shows what each
// result was. On a click: the lookup that decides whether a tip is shown is kept, and this one is not.
const OnChainCheck = ({ comment, reply, tip, community }: Pick<TipRowProps, 'comment' | 'reply' | 'tip' | 'community'>) => {
  const rpcUrl = useTippingRpcUrl(tip.chainId);
  // The result belongs to the record it was found for. A community can rewrite a tip in a later update, and
  // what the chain said about the earlier one says nothing about the new one.
  const tipKey = getTipResultKey(tip, String(reply.cid), String(comment.cid));
  const [checked, setChecked] = useState<{ tipKey: string; request: number; state: OnChainState }>({ tipKey, request: 0, state: { status: 'idle' } });
  const state: OnChainState = checked.tipKey === tipKey ? checked.state : { status: 'idle' };
  const verify = () => {
    if (!rpcUrl) {
      return;
    }
    const request = checked.request + 1;
    // A check writes its result only while it is the latest one asked for: one started for an earlier
    // record, or before "verify again", must not replace a newer check's result when it ends after it.
    const setState = (next: OnChainState) => setChecked((current) => (current.request > request ? current : { tipKey, request, state: next }));
    setState({ status: 'checking' });
    // every transaction has to be sent by one of the tipper's proven wallets and end with the binding of the
    // tipped comment, and the tip is the first transfer to a wallet the tipped author proved
    Promise.all([getProvenWalletAddresses(reply, undefined, community), getProvenWalletAddresses(comment, undefined, community)])
      .then(([senders, recipients]) => checkTipOnChain(rpcUrl, tip, senders, getTipRecipientWallets(recipients, senders), getParentBindingSuffix(String(comment.cid))))
      .then(
        (result) => setState({ status: 'done', result }),
        (error: unknown) => setState({ status: 'error', message: error instanceof Error ? error.message : String(error) }),
      );
  };
  const error = state.status === 'done' ? getOnChainFactsError(state.result) : undefined;
  const hasFees = tip.fees.length > 0;
  return (
    <>
      <dt>on chain</dt>
      <dd>
        {state.status === 'idle' &&
          (rpcUrl ? (
            <button type='button' onClick={verify}>
              verify with RPC
            </button>
          ) : (
            <span className={styles.dim}>not checked: no RPC url is set for chain id {tip.chainId}</span>
          ))}
        {state.status === 'checking' && <span className={styles.dim}>verifying with RPC...</span>}
        {state.status === 'error' && <span className={styles.error}>could not check: {state.message}</span>}
        {(state.status === 'error' || (state.status === 'done' && error)) && rpcUrl && (
          <>
            {' '}
            <button type='button' onClick={verify}>
              verify again
            </button>
          </>
        )}
        {state.status === 'done' &&
          (error ? (
            <span className={styles.error}>not verified: {error}</span>
          ) : (
            <span className={styles.dim}>
              verified on chain: the tip{hasFees && (tip.fees.length > 1 ? ' and its fees' : ' and its fee')} {hasFees ? 'were' : 'was'} mined, sent by the tipper, bound
              to this comment, and {hasFees ? 'carry' : 'carries'} what the community wrote
            </span>
          ))}
      </dd>
    </>
  );
};

// one tip of the list. It shows at once, and says "verifying" until its own check is done.
const TipRow = ({ community, comment, reply, tip, rivals }: TipRowProps) => (
  <li>
    <details>
      <summary>
        <TokenAmount chainId={tip.chainId} type={tip.type} address={tip.token} amount={tip.amount} />
        {tip.tokenId !== undefined && ` #${tip.tokenId}`} from {reply.author?.shortAddress ?? reply.author?.address}{' '}
        <span className={styles.dim}>{formatTipTime(reply.timestamp)}</span>{' '}
        <Suspense fallback={<span className={styles.dim}>verifying...</span>}>
          <TipStatus community={community} comment={comment} reply={reply} rivals={rivals} />
        </Suspense>
      </summary>
      <dl className={styles.tipDetails}>
        <dt>status</dt>
        <Suspense fallback={<dd className={styles.dim}>verifying the wallet proofs...</dd>}>
          <TipCheckDetails community={community} comment={comment} reply={reply} />
        </Suspense>
        <dt>message</dt>
        <dd>{reply.content || <span className={styles.dim}>none</span>}</dd>
        <dt>tipper</dt>
        <dd>{reply.author?.address}</dd>
        <dt>from wallet</dt>
        <dd>{tip.from}</dd>
        <dt>to wallet</dt>
        <dd>{tip.to}</dd>
        <dt>token</dt>
        <dd>
          {tip.type}
          {tip.token && ` ${tip.token}`}
          {tip.tokenId !== undefined && ` #${tip.tokenId}`}
        </dd>
        {tip.amount !== undefined && (
          <>
            <dt>amount</dt>
            <dd>
              <TokenAmount chainId={tip.chainId} type={tip.type} address={tip.token} amount={tip.amount} /> ({tip.amount.toString()} base units)
            </dd>
          </>
        )}
        <dt>chain id</dt>
        <dd>{tip.chainId}</dd>
        <dt>transaction</dt>
        <dd>{tip.txHash}</dd>
        {tip.fees.map((fee) => (
          <Fragment key={fee.recipient}>
            <dt>{isBurnAddress(fee.recipient) ? 'fee, burned' : 'fee'}</dt>
            <dd>
              <TokenAmount chainId={tip.chainId} type={fee.token ? 'erc20' : 'native'} address={fee.token} amount={fee.amount} /> to {fee.recipient}, transaction{' '}
              {fee.txHash}
            </dd>
          </Fragment>
        ))}
        <OnChainCheck comment={comment} reply={reply} tip={tip} community={community} />
        <dt>reply</dt>
        <dd>{reply.cid}</dd>
      </dl>
    </details>
  </li>
);

interface TipListProps {
  community?: Community;
  comment: Comment;
  replies: (Comment | undefined)[];
}

const formatTipTime = (timestamp: unknown): string => (typeof timestamp === 'number' ? new Date(timestamp * 1000).toLocaleString() : 'unknown');

// Every tip the loaded replies claim for the comment, newest first, each with its own verification
// state. A tip that does not verify, or that shares a transaction with another reply's, is listed and is not in the totals.
const TipList = ({ community, comment, replies }: TipListProps) => {
  const rivals = getSharedTransactionClaims(replies);
  const entries = getTipReplies(comment, replies)
    .flatMap((reply) => {
      const tip = getTip(reply);
      return tip ? [{ reply, tip }] : [];
    })
    .sort((a, b) => (b.reply.timestamp ?? 0) - (a.reply.timestamp ?? 0));
  return (
    <ul className={styles.tipList}>
      {entries.map(({ reply, tip }) => (
        <TipRow key={reply.cid ?? tip.txHash} community={community} comment={comment} reply={reply} tip={tip} rivals={rivals.get(String(reply.cid))} />
      ))}
    </ul>
  );
};

const VerifiedTipTotals = ({ comment, replies }: VerifiedTipTotalsProps) => {
  const [isListOpen, setIsListOpen] = useState(false);
  // a record is judged by the contract it names, whatever the community publishes now
  const community = useTipCommunity(comment.communityAddress);
  // the account's own replies come without their signed records, and are read from this comment's pages
  const pagedComment: Comment = useComment({ commentCid: comment.cid, onlyIfCached: true });
  const signedReplies = replies.map((reply) => withSignedRecords(reply, pagedComment));
  const totals = use(useVerifiedTipTotals(community ? comment : undefined, signedReplies, community));
  if (!totals.length) {
    return null;
  }
  return (
    <>
      <span
        className={styles.tip}
        title='summed per chain and token from the tips on the loaded replies that are verified on their chain. Fees are not added, and replies that are not loaded are not counted.'
      >
        tips:{' '}
        {totals.map((total, index) => (
          <span key={getTokenKey({ ...total, address: total.token })}>
            {index > 0 && ', '}
            <TokenAmount chainId={total.chainId} type={total.type} address={total.token} amount={total.amount} />
            {total.type === 'erc721' && ` ×${total.count}`}
          </span>
        ))}
      </span>
      <button
        type='button'
        className={styles.linkButton}
        aria-expanded={isListOpen}
        onClick={(event) => {
          event.stopPropagation();
          setIsListOpen(!isListOpen);
        }}
      >
        {isListOpen ? 'hide tips' : 'list tips'}
      </button>
      {isListOpen && (
        <div className={styles.tipListWrapper} onClick={stopPropagation}>
          <Suspense fallback={<span className={styles.dim}>checking the tips...</span>}>
            <TipList community={community} comment={comment} replies={signedReplies} />
          </Suspense>
        </div>
      )}
    </>
  );
};

// what a comment was tipped, summed from its loaded replies, one total per token. A tip that does
// not verify against its tipper's and this comment's author's wallets, or whose transaction is not
// found on its chain to be that transfer, is left out.
export const TipTotals = ({ comment, replies, updatedReplies }: TipTotalsProps) => {
  const latestReplies = replies?.map((reply, index) => withLatestTip(reply, updatedReplies?.[index])) ?? [];
  if (!comment || !getTipReplies(comment, latestReplies).length) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <VerifiedTipTotals comment={comment} replies={latestReplies} />
    </Suspense>
  );
};

interface TipFormProps {
  comment: Comment;
  updatedComment?: Comment;
  config: TippingConfig;
  tokens: TipToken[];
}

interface TokenBalanceProps {
  token: TipToken;
  // the in-app wallet that pays
  owner: string;
}

// what the in-app wallet holds of the token, in whole tokens, or the number of NFTs held
const LoadedTokenBalance = ({ token, owner }: TokenBalanceProps) => {
  const rpcUrl = useTippingRpcUrl(token.chainId);
  const { symbol, decimals } = use(getTokenInfo(rpcUrl, token));
  const balance = use(getBalanceOnce(rpcUrl, token, owner));
  if (balance === undefined) {
    return <>balance unavailable</>;
  }
  if (token.type === 'erc721') {
    return (
      <>
        you hold {String(balance)} {symbol}
      </>
    );
  }
  return (
    <>
      you have {decimals === undefined ? `${balance} base units of` : formatTokenAmount(balance, decimals)} {symbol}
    </>
  );
};

const TokenBalance = (props: TokenBalanceProps) => (
  <Suspense fallback='checking balance...'>
    <LoadedTokenBalance {...props} />
  </Suspense>
);

interface TipInputsProps {
  tokens: TipToken[];
  // a tip is under way
  busy: boolean;
  sendTip: (options: { token: TipToken; amountOrTokenId: bigint; content: string }) => Promise<void>;
}

const LoadedTipInputs = ({ tokens, busy, sendTip }: TipInputsProps) => {
  const [tokenKey, setTokenKey] = useState(getTokenKey(tokens[0]));
  const [amountText, setAmountText] = useState('');
  const [content, setContent] = useState('');
  const token = tokens.find((token) => getTokenKey(token) === tokenKey) ?? tokens[0];
  const rpcUrl = useTippingRpcUrl(token.chainId);
  const { decimals } = use(getTokenInfo(rpcUrl, token));
  const inAppWalletAddress = getInAppWallet(useAccount())?.address;

  // An NFT is tipped by its token id; a fungible amount is typed in whole tokens. When a token's decimals
  // could not be read no amount is parsed: reading it as base units and then as whole tokens once a later
  // read succeeds would change what the same typed number means.
  const decimalsIssue = getDecimalsInputIssue(token, rpcUrl, decimals);
  const decimalsUnknown = decimalsIssue !== undefined;
  const amountOrTokenId =
    token.type === 'erc721'
      ? /^\d+$/.test(amountText.trim())
        ? BigInt(amountText.trim())
        : undefined
      : decimalsUnknown
        ? undefined
        : parseTokenAmount(amountText, decimals ?? 0);
  const inputError = decimalsUnknown
    ? decimalsIssue
    : token.type === 'erc721'
      ? amountOrTokenId === undefined
        ? 'invalid token id'
        : undefined
      : getTipAmountError(token, amountOrTokenId);
  // every fee the tip owes, each paid on top of it to its own recipient
  const fees = amountOrTokenId !== undefined && !inputError ? getOwedFees(token, token.type === 'erc721' ? 0n : amountOrTokenId) : [];

  return (
    <>
      <select aria-label='Tip token' value={getTokenKey(token)} onChange={(event) => setTokenKey(event.target.value)}>
        {tokens.map((token) => (
          <option key={getTokenKey(token)} value={getTokenKey(token)}>
            chain {token.chainId} {token.type} {token.address ?? ''}
          </option>
        ))}
      </select>
      {inAppWalletAddress && (
        <span className={styles.dim}>
          <TokenBalance token={token} owner={inAppWalletAddress} />
        </span>
      )}
      <input
        aria-label={token.type === 'erc721' ? 'Token id' : 'Tip amount'}
        className={styles.amount}
        placeholder={token.type === 'erc721' ? 'token id' : 'amount'}
        value={amountText}
        onChange={(event) => setAmountText(event.target.value)}
      />
      <TokenAmount chainId={token.chainId} type={token.type} address={token.address} />
      <input aria-label='Tip message' className={styles.content} placeholder='message (optional)' value={content} onChange={(event) => setContent(event.target.value)} />
      <button
        type='button'
        disabled={busy || amountOrTokenId === undefined || Boolean(inputError)}
        onClick={() => amountOrTokenId !== undefined && sendTip({ token, amountOrTokenId, content })}
      >
        send tip
      </button>
      <span className={[styles.line, styles.dim].join(' ')}>
        {token.minAmount !== undefined && (
          <>
            minimum <TokenAmount chainId={token.chainId} type={token.type} address={token.address} amount={token.minAmount} />.{' '}
          </>
        )}
        {fees.length
          ? fees.map((fee, index) => (
              <Fragment key={fee.recipient}>
                {index > 0 && ' '}
                fee <TokenAmount chainId={token.chainId} type={fee.token ? 'erc20' : 'native'} address={fee.token} amount={fee.amount} /> to {fee.recipient}
                {isBurnAddress(fee.recipient) && ' (burned)'}, paid on top in its own transaction.
              </Fragment>
            ))
          : amountText && (inputError ?? 'no fee.')}
      </span>
    </>
  );
};

// The form, and the state of a tip already under way. A tip that was sent but whose reply is not
// accepted yet is listed with a way to continue, since its transfer can't be taken back.
const TipForm = ({ comment, updatedComment, config, tokens }: TipFormProps) => {
  // why no tip is offered on this comment: the community would refuse the reply, or never show its tip
  const offerBlock = useTipOfferBlock(comment, updatedComment, config.community);
  const { pendingTip, status, error, mined, feeFailed, accepted, claimPublished, otherAccount, sendTip, resumeTip, resendFee, discardTip } = useTip(
    comment,
    config,
    offerBlock,
  );
  const feeHashes = (pendingTip?.fees ?? []).flatMap((fee) => (fee.txHash ? [`fee ${fee.txHash}`] : []));
  const discard = () => {
    if (
      window.confirm(
        mined
          ? 'forget this tip? its transfer was already sent and stays sent, only the reply that claims it is dropped.'
          : 'forget this tip? its transfer was signed and may already have been sent, and stays sent if it was. Only the reply that claims it is dropped.',
      )
    ) {
      void discardTip();
    }
  };

  return (
    <div className={styles.form} onClick={stopPropagation}>
      {pendingTip ? (
        <>
          <span className={styles.dim} title={feeHashes.length ? feeHashes.join(', ') : undefined}>
            {pendingTip.txHash ? `tip ${mined ? 'sent' : 'signed, not confirmed yet'} in ${pendingTip.txHash}` : 'tip not sent yet'}
          </span>
          {!status &&
            (otherAccount ? (
              <span className={styles.dim}>started by another account: switch back to it to continue</span>
            ) : (
              <>
                {accepted ? (
                  // the reply is there with its tip record: publishing again would send a second reply
                  !error && <span className={styles.dim}>the community accepted the tip reply. Only this record is left to forget.</span>
                ) : feeFailed ? (
                  <button type='button' onClick={resendFee}>
                    resend fee
                  </button>
                ) : mined && claimPublished && !error ? (
                  // it went out before this page loaded or is waiting for the community: publishing again is the user's call
                  <>
                    <span className={styles.dim}>the tip reply was published, waiting for the community</span>
                    <button type='button' onClick={resumeTip}>
                      publish the tip reply again
                    </button>
                  </>
                ) : mined && !error ? (
                  // its reply is being published or waits for the community, and publishing again now would send the claim twice
                  <span className={styles.dim}>publishing the tip reply...</span>
                ) : (
                  <button type='button' onClick={resumeTip}>
                    {mined ? 'publish the tip reply again' : 'continue'}
                  </button>
                )}
                <button type='button' onClick={discard}>
                  forget
                </button>
              </>
            ))}
        </>
      ) : offerBlock ? (
        <span className={styles.dim}>no tip can be sent: {offerBlock}</span>
      ) : tokens.length ? (
        <Suspense fallback={<span className={styles.dim}>reading the token...</span>}>
          <LoadedTipInputs tokens={tokens} busy={Boolean(status)} sendTip={sendTip} />
        </Suspense>
      ) : null}
      {status && <span className={[styles.line, styles.status].join(' ')}>{status}</span>}
      {error && <span className={[styles.line, styles.error].join(' ')}>{error}</span>}
    </div>
  );
};

// Whether a comment's author published a wallet that could be paid. Only the shape is read here, so
// that every comment in a thread stays cheap; the proof itself is verified when a tip is sent.
const hasWalletEntry = (comment: Comment | undefined): boolean => {
  const wallets: unknown = comment?.author?.wallets;
  return Boolean(wallets && typeof wallets === 'object' && Object.values(wallets).some((wallet) => wallet?.signature?.type === walletSignatureType));
};

interface TipRecoveryProps {
  comment: Comment;
}

// A tip that was started and whose community no longer publishes tipping/v1 options: its reply can't
// be published, but its transaction hash stays visible and the record can be forgotten.
const TipRecovery = ({ comment }: TipRecoveryProps) => {
  const { pendingTip, error, otherAccount, discardTip } = useTip(comment, undefined);
  if (!pendingTip) {
    return null;
  }
  return (
    <div className={styles.form} onClick={stopPropagation}>
      <span className={styles.dim}>
        {pendingTip.txHash ? `tip signed in ${pendingTip.txHash}` : 'tip not sent yet'}. The community's tipping options are not loaded or no longer published, so its
        reply can't be published now.
      </span>
      {!otherAccount && (
        <button
          type='button'
          onClick={() =>
            window.confirm('forget this tip? its transfer may already have been sent and stays sent if it was. Only the reply that claims it is dropped.') &&
            void discardTip()
          }
        >
          forget
        </button>
      )}
      {/* why a forget was refused: nothing else in this view would say */}
      {error && <span className={[styles.line, styles.error].join(' ')}>{error}</span>}
    </div>
  );
};

interface TipToolsProps {
  comment?: Comment;
  // the live version of the comment, where one has arrived: what says whether it was removed since it loaded
  updatedComment?: Comment;
  config?: TippingConfig;
}

// The tip action of a comment. Renders nothing unless the community publishes tipping/v1 options
// and the comment's author published a wallet. Meant to sit in a wrapping
// flex row: the form takes a line of its own below the button.
function TipTools({ comment, updatedComment, config }: TipToolsProps) {
  const [isOpen, setIsOpen] = useState(false);
  // a tip of this comment whose reply is not accepted yet keeps the form on screen
  const hasPendingTip = useHasPendingTip(comment?.cid);
  // any proven wallet of the author can be paid on any chain, so every whitelisted token is offered
  const tokens = config && hasWalletEntry(comment) ? config.tokens : [];
  if (comment?.cid && !config && hasPendingTip) {
    return <TipRecovery comment={comment} />;
  }
  if (!comment?.cid || !config || (!tokens.length && !hasPendingTip)) {
    return null;
  }
  const toggle = (event: MouseEvent) => {
    event.stopPropagation();
    setIsOpen(!isOpen);
  };
  return (
    <>
      {tokens.length > 0 && (
        <button type='button' className={styles.linkButton} onClick={toggle} aria-expanded={isOpen}>
          tip
        </button>
      )}
      {(isOpen || hasPendingTip) && <TipForm comment={comment} updatedComment={updatedComment} config={config} tokens={tokens} />}
    </>
  );
}

export default TipTools;
