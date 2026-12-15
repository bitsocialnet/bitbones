// The chain side of tipping: reads and plain transfers through one RPC url. Every write here moves
// real funds. The Node suite covers it against stub RPCs; nothing in it has moved funds on a live chain.
import {
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  erc721Abi,
  decodeFunctionResult,
  http,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
} from 'viem';
import type { Address, Hash, Hex, PublicClient, TransactionSerialized } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Tip, TipTokenType } from './tipping';

const publicClients = new Map<string, PublicClient>();

const getPublicClient = (rpcUrl: string): PublicClient => {
  let client = publicClients.get(rpcUrl);
  if (!client) {
    client = createPublicClient({ transport: http(rpcUrl) });
    publicClients.set(rpcUrl, client);
  }
  return client;
};

// The chain an RPC serves is whatever it reports, so every write asks first. Rejects when the RPC
// is on another chain than the one the tip is meant for: a transfer sent there would move funds on
// the wrong network, and the community would never find it.
export const ensureRpcChainId = async (rpcUrl: string, chainId: number): Promise<void> => {
  const reported = await getPublicClient(rpcUrl).getChainId();
  if (reported !== chainId) {
    throw Error(`the RPC set for chain id ${chainId} (${rpcUrl}) reports chain id ${reported}. Nothing was sent: set an RPC url of chain ${chainId} in settings`);
  }
};

// the coin of the chains a tip is likely to be tried on; any other chain's coin is named by its chain id
const nativeSymbols: Record<number, string> = { 1: 'ETH', 10: 'ETH', 137: 'POL', 8453: 'ETH', 42161: 'ETH', 11155111: 'SepoliaETH' };

const getNativeSymbol = (chainId: number): string => nativeSymbols[chainId] ?? `coin of chain ${chainId}`;

interface ChainToken {
  chainId: number;
  type: TipTokenType;
  // the token contract; undefined for native
  address?: string;
}

export interface TokenInfo {
  symbol: string;
  // undefined when the contract did not say, so amounts stay in base units
  decimals?: number;
}

const shortAddress = (address: string | undefined): string => (address ? `${address.substring(0, 6)}…${address.substring(address.length - 4)}` : '');

const loadTokenInfo = async (rpcUrl: string, token: ChainToken): Promise<TokenInfo> => {
  if (token.type === 'native') {
    // the chain's own coin, which has 18 decimals on every EVM chain
    return { symbol: getNativeSymbol(token.chainId), decimals: 18 };
  }
  // decimals read from a node on another chain would be another token's, and a tip typed in whole
  // tokens would then move the wrong amount
  await ensureRpcChainId(rpcUrl, token.chainId);
  const client = getPublicClient(rpcUrl);
  const address = token.address as Address;
  const symbol = await client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }).catch(() => shortAddress(address));
  if (token.type === 'erc721') {
    return { symbol, decimals: 0 };
  }
  // a failed read rejects, so getTokenInfo shows the fallback and reads again later; it is not cached as "no decimals"
  const decimals = await client.readContract({ address, abi: erc20Abi, functionName: 'decimals' });
  return { symbol, decimals };
};

const tokenInfos = new Map<string, Promise<TokenInfo>>();

// The same promise for the same token, so a component can read it with React's use(). It never
// rejects: a token whose contract can't be read is shown by its address, in base units.
export const getTokenInfo = (rpcUrl: string | undefined, token: ChainToken): Promise<TokenInfo> => {
  const key = `${rpcUrl}\n${token.chainId}\n${token.type}\n${token.address?.toLowerCase()}`;
  let tokenInfo = tokenInfos.get(key);
  if (!tokenInfo) {
    const fallback: TokenInfo = { symbol: token.type === 'native' ? getNativeSymbol(token.chainId) : shortAddress(token.address) };
    // A failed read is shown as the fallback, then forgotten a few seconds later so a corrected RPC url
    // or a recovered node is tried again. It is kept until then because React's use() asks for the
    // promise again after it settles, and a new promise each time would never render the fallback.
    tokenInfo = rpcUrl
      ? loadTokenInfo(rpcUrl, token).catch(() => {
          setTimeout(() => tokenInfos.delete(key), 5000);
          return fallback;
        })
      : Promise.resolve(token.type === 'native' ? { ...fallback, decimals: 18 } : fallback);
    tokenInfos.set(key, tokenInfo);
  }
  return tokenInfo;
};

// base units for native and erc20, the number of tokens held for erc721
export const getBalance = (rpcUrl: string, token: ChainToken, owner: string): Promise<bigint> => {
  const client = getPublicClient(rpcUrl);
  if (token.type === 'native') {
    return client.getBalance({ address: owner as Address });
  }
  return client.readContract({ address: token.address as Address, abi: erc20Abi, functionName: 'balanceOf', args: [owner as Address] });
};

const balanceReads = new Map<string, Promise<bigint | undefined>>();
// one promise for a chain without an RPC url, so React's use() settles on it
const noBalance = Promise.resolve<bigint | undefined>(undefined);

// The same promise for the same wallet and token for a few seconds, so a component can read it with
// React's use() without a request per render. undefined when it can't be read, e.g. the RPC is on
// another chain. A failed read is kept for the window too: React asks for the promise again after it
// settles, and a new one each time would never show the result.
export const getBalanceOnce = (rpcUrl: string | undefined, token: ChainToken, owner: string): Promise<bigint | undefined> => {
  if (!rpcUrl) {
    return noBalance;
  }
  const key = `${rpcUrl}\n${token.chainId}\n${token.type}\n${token.address?.toLowerCase()}\n${owner.toLowerCase()}`;
  let read = balanceReads.get(key);
  if (!read) {
    read = ensureRpcChainId(rpcUrl, token.chainId)
      .then(() => getBalance(rpcUrl, token, owner))
      .catch(() => undefined);
    balanceReads.set(key, read);
    setTimeout(() => balanceReads.delete(key), 10_000);
  }
  return read;
};

interface TransferOptions {
  rpcUrl: string;
  token: ChainToken;
  to: string;
  // base units for native and erc20, the token id for erc721
  amountOrTokenId: bigint;
  // the parent binding of the comment being tipped (getParentBindingSuffix). Every transaction a
  // tip claim names ends with it. Passed in, not built here, so this file imports no relative values.
  parentBinding: Hex;
}

const burnAbi = [{ type: 'function', name: 'burn', stateMutability: 'nonpayable', inputs: [{ name: 'value', type: 'uint256' }], outputs: [] }] as const;

// An ERC-20 moved to the zero address is destroyed by the token's own burn(uint256), which is how
// tipping/v1 pays a fee whose recipient is the zero address: many tokens revert on a plain transfer
// there. The Transfer event to the zero address that the community looks for is the same. Only a fee
// goes there: a tip is paid to a wallet its author proved.
const isBurn = (token: ChainToken, to: string): boolean => token.type === 'erc20' && BigInt(to) === 0n;

// The transaction of one plain transfer from `from`, ending with the parent binding (tipping/v1):
// the native coin is a direct send whose data is the suffix, a token transfer is the normal
// calldata followed by the suffix, which the ABI decoder ignores.
const buildTransfer = ({ token, to: recipient, amountOrTokenId, parentBinding: suffix }: TransferOptions, from: Address) => {
  // a proven address may have any letter case, and viem refuses a mixed case one whose checksum is wrong
  const to = recipient.toLowerCase();
  if (token.type === 'native') {
    return { to: to as Address, value: amountOrTokenId, data: suffix };
  }
  const data = isBurn(token, to)
    ? encodeFunctionData({ abi: burnAbi, functionName: 'burn', args: [amountOrTokenId] })
    : token.type === 'erc20'
      ? encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to as Address, amountOrTokenId] })
      : encodeFunctionData({ abi: erc721Abi, functionName: 'safeTransferFrom', args: [from, to as Address, amountOrTokenId] });
  return { to: token.address as Address, data: concatHex([data, suffix]) };
};

// The fees a transfer is signed with, so that the cost checked before sending is the cost sent: the
// node refuses a transaction whose balance does not cover gas times the fee cap. A chain without
// EIP-1559 fees is priced by its gas price.
export type GasFees = { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | { gasPrice: bigint };

const getFees = async (client: PublicClient): Promise<GasFees> => {
  try {
    const { maxFeePerGas, maxPriorityFeePerGas } = await client.estimateFeesPerGas({ chain: null, type: 'eip1559' });
    return { maxFeePerGas, maxPriorityFeePerGas };
  } catch {
    return { gasPrice: await client.getGasPrice() };
  }
};

const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const topicAddress = (topic: Hex | undefined): string => `0x${(topic ?? '').slice(26)}`.toLowerCase();

// What the token's Transfer events say would reach `to`, were the transfer sent now: the largest of them.
// undefined where it can't be told: the RPC has no eth_simulateV1, the call fails there, or it emits no
// such event. The receipt is checked after mining either way.
const getSimulatedDelivery = async (client: PublicClient, from: Address, transaction: { to: Address; data: Hex }, to: string): Promise<bigint | undefined> => {
  try {
    const [block] = await client.simulateBlocks({ blocks: [{ calls: [{ account: from, to: transaction.to, data: transaction.data }] }] });
    const [call] = block.calls;
    if (call.status !== 'success') {
      return undefined;
    }
    const received = (call.logs ?? []).flatMap((log) =>
      log.address.toLowerCase() === transaction.to.toLowerCase() &&
      log.topics[0] === transferTopic &&
      log.topics.length === 3 &&
      log.data !== '0x' &&
      topicAddress(log.topics[2]) === to.toLowerCase()
        ? [BigInt(log.data)]
        : [],
    );
    return received.length ? received.reduce((largest, amount) => (amount > largest ? amount : largest)) : undefined;
  } catch {
    return undefined;
  }
};

// What sending would cost, without sending: the gas the transfer needs, and the most the transaction
// will pay per gas. A receiver with code, or a token contract that rejects trailing calldata, reverts
// here, before any money has moved. Rejects with the RPC's error then.
// `fees` are the gas fees the cost was counted with: handed to signTransfer, the transfer is signed with
// the cap that was checked against the balance, not with one read again later.
export const simulateTransfer = async (options: TransferOptions & { privateKey: Hex }): Promise<{ gas: bigint; gasPrice: bigint; fees: GasFees }> => {
  await ensureRpcChainId(options.rpcUrl, options.token.chainId);
  const account = privateKeyToAccount(options.privateKey);
  const client = getPublicClient(options.rpcUrl);
  const transaction = buildTransfer(options, account.address);
  const [gas, fees] = await Promise.all([client.estimateGas({ account, ...transaction }), getFees(client)]);
  if (options.token.type === 'erc721') {
    // A gas estimate passes on a contract that takes any call and moves nothing, and the fee would then be
    // paid for an NFT that stayed where it was. The sender has to own the token to begin with.
    const owner = await client
      .readContract({ address: options.token.address as Address, abi: erc721Abi, functionName: 'ownerOf', args: [options.amountOrTokenId] })
      .catch(() => undefined);
    if (owner?.toLowerCase() !== account.address.toLowerCase()) {
      throw Error(`the in-app wallet does not own token #${options.amountOrTokenId} of ${options.token.address}, or the contract is no ERC-721`);
    }
  }
  if (options.token.type === 'erc20' && !isBurn(options.token, options.to)) {
    // A token that takes a cut on every transfer delivers less than is sent. Such a tip is not the amount
    // the user chose, and such a fee is below what the community asks, however often it is sent.
    const delivered = await getSimulatedDelivery(client, account.address, transaction, options.to);
    if (delivered !== undefined && delivered < options.amountOrTokenId) {
      throw Error(
        `the token would deliver ${delivered} base units of the ${options.amountOrTokenId} sent: it takes a cut on transfers, so it can't pay an exact amount. Nothing was sent`,
      );
    }
  }
  // burn(uint256) returns nothing to read
  if (options.token.type === 'erc20' && !isBurn(options.token, options.to)) {
    // a token that returns false instead of reverting passes the gas estimate and moves nothing
    const { data } = await client.call({ account, ...transaction });
    if (data && data !== '0x' && decodeFunctionResult({ abi: erc20Abi, functionName: 'transfer', data }) === false) {
      throw Error('the token returned false for this transfer, so it would move nothing');
    }
  }
  return { gas, gasPrice: 'gasPrice' in fees ? fees.gasPrice : fees.maxFeePerGas, fees };
};

// ---------------------------------------------------------------------------------------------
// a tip and its token fees in one transaction
// ---------------------------------------------------------------------------------------------

// The contract the in-app wallet delegates its code to (EIP-7702) to send several token transfers as one
// transaction: Simple7702Account of eth-infinitism, at the same address on every chain it is deployed on.
// Its executeBatch runs only when the account calls itself, and its fallback is payable, so the wallet
// still takes a native tip whose data is the parent binding.
export const batchImplementation: Address = '0xe6Cae83BdE06E4c305530e199D7217f42808555B';

const batchAbi = [
  {
    type: 'function',
    name: 'executeBatch',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'data', type: 'bytes' },
        ],
      },
    ],
    outputs: [],
  },
] as const;

// The chains a wallet without code is delegated on: those known to take an EIP-7702 transaction, with the
// batch contract checked to be there. Ethereum, Sepolia, and the id local development chains use. The
// contract's code alone does not say it: it is also deployed on chains that have no EIP-7702, where a node
// ignores the authorization in a gas estimate, the estimate passes, and the signed transaction is then
// refused for its type with the tip already saved as a batch.
const delegationChainIds: readonly number[] = [1, 11155111, 31337];

// the code of an account that has delegated to a contract: 0xef0100 and the contract's address
const delegationPrefix = '0xef0100';

// Whether the wallet can send a batch on this chain, and whether it still has to delegate to do so:
// - 'delegated': its code is the batch contract's already;
// - 'plain': it has no code, and the batch transaction carries the authorization that delegates it;
// - undefined: the batch contract is not on this chain, the wallet runs other code, which is left alone, or
//   the wallet has no code and the chain is not one it is delegated on.
export const getBatchSupport = async (rpcUrl: string, chainId: number, owner: string): Promise<'delegated' | 'plain' | undefined> => {
  await ensureRpcChainId(rpcUrl, chainId);
  const client = getPublicClient(rpcUrl);
  const [implementationCode, ownerCode] = await Promise.all([client.getCode({ address: batchImplementation }), client.getCode({ address: owner as Address })]);
  if (!implementationCode || implementationCode === '0x') {
    return undefined;
  }
  if (!ownerCode || ownerCode === '0x') {
    return delegationChainIds.includes(chainId) ? 'plain' : undefined;
  }
  return ownerCode.toLowerCase() === `${delegationPrefix}${batchImplementation.substring(2).toLowerCase()}` ? 'delegated' : undefined;
};

interface BatchOptions {
  rpcUrl: string;
  chainId: number;
  privateKey: Hex;
  // the token transfers, in the order they run: the tip's first, as tipping/v1 finds the tip by position
  transfers: Pick<TransferOptions, 'token' | 'to' | 'amountOrTokenId'>[];
  parentBinding: Hex;
  // the wallet has no code yet: the transaction carries the authorization that delegates it
  delegate: boolean;
}

// The one transaction of a batch: the wallet calls executeBatch on itself, and the outer input ends with
// the parent binding, which is where tipping/v1 looks for it. The inner calls carry no suffix.
const buildBatch = ({ transfers, parentBinding }: BatchOptions, from: Address) => {
  const calls = transfers.map((transfer) => {
    if (transfer.token.type === 'native') {
      // coin moved by an inner call emits no event, and is not a tip or a fee under tipping/v1
      throw Error('the native coin cannot be part of a batch');
    }
    const { to: target, data } = buildTransfer({ ...transfer, rpcUrl: '', parentBinding: '0x' }, from);
    return { target, value: 0n, data };
  });
  return { to: from, data: concatHex([encodeFunctionData({ abi: batchAbi, functionName: 'executeBatch', args: [calls] }), parentBinding]) };
};

// The authorization that delegates the wallet to the batch contract, for a transaction the wallet sends
// itself at `nonce`: the sender's nonce is counted up before the authorization is read, so it names the next one.
const signBatchAuthorization = (options: BatchOptions, nonce: number) =>
  privateKeyToAccount(options.privateKey).signAuthorization({ contractAddress: batchImplementation, chainId: options.chainId, nonce: nonce + 1 });

// The gas limit of a first batch: its estimate and a tenth on top, since the transfers signed in front of it
// change what the batch reads. The cost shown and checked against the balance uses the same limit.
const withBatchMargin = (estimate: bigint): bigint => (estimate * 11n) / 10n;

// Whether the wallet's transactions have to be sent one at a time, each mined before the next is sent. A
// node's transaction pool takes only one transaction in flight from an account that is delegated, and from
// one whose delegation is on its way in a transaction's authorization: a second is refused until the first is
// mined. `raws` are the signed transactions about to be sent.
export const sendsOneAtATime = async (rpcUrl: string, owner: string, raws: string[]): Promise<boolean> => {
  if (raws.some((raw) => (parseTransaction(raw as Hex).authorizationList?.length ?? 0) > 0)) {
    return true;
  }
  const code = await getPublicClient(rpcUrl).getCode({ address: owner as Address });
  return Boolean(code && code !== '0x');
};

// Whether every one of these transactions is in a block, whether it succeeded or not. Rejects when the RPC
// can't say: only its "no receipt" answer means not mined.
export const areAllMined = async (rpcUrl: string, hashes: string[]): Promise<boolean> => {
  const client = getPublicClient(rpcUrl);
  const mined = await Promise.all(
    hashes.map((hash) =>
      client.getTransactionReceipt({ hash: hash as Hash }).then(
        () => true,
        (error: unknown) => {
          if (error instanceof TransactionReceiptNotFoundError) {
            return false;
          }
          throw error;
        },
      ),
    ),
  );
  return mined.every(Boolean);
};

// resolves once the transaction is in a block, whether it succeeded or not
export const waitUntilMined = async (rpcUrl: string, hash: string): Promise<void> => {
  await getPublicClient(rpcUrl).waitForTransactionReceipt({ hash: hash as Hash });
};

// What sending the batch would cost, without sending it. Rejects where the chain has no EIP-7702, the
// token rejects a transfer, or the batch contract rejects the call: the caller then sends the transfers apart.
export const simulateBatch = async (options: BatchOptions): Promise<{ gas: bigint; gasPrice: bigint; fees: GasFees }> => {
  await ensureRpcChainId(options.rpcUrl, options.chainId);
  const account = privateKeyToAccount(options.privateKey);
  const client = getPublicClient(options.rpcUrl);
  const fees = await getFees(client);
  if ('gasPrice' in fees) {
    throw Error('this chain has no EIP-1559 fees, which a batch needs');
  }
  const authorizationList = options.delegate
    ? [await signBatchAuthorization(options, await client.getTransactionCount({ address: account.address, blockTag: 'pending' }))]
    : undefined;
  const estimate = await client.estimateGas({ account, ...buildBatch(options, account.address), ...(authorizationList && { authorizationList }) });
  // the gas limit signBatch gives a first batch, which is what the node holds the balance against
  return { gas: options.delegate ? withBatchMargin(estimate) : estimate, gasPrice: fees.maxFeePerGas, fees };
};

// Signs the batch at `nonce`, as signTransfer signs one transfer: nothing is sent, and the hash is known.
export const signBatch = async (options: BatchOptions & { nonce: number; fees?: GasFees }): Promise<SignedTransfer> => {
  await ensureRpcChainId(options.rpcUrl, options.chainId);
  const account = privateKeyToAccount(options.privateKey);
  const walletClient = createWalletClient({ account, transport: http(options.rpcUrl) });
  const fees = options.fees ?? (await getFees(getPublicClient(options.rpcUrl)));
  if ('gasPrice' in fees) {
    throw Error('this chain has no EIP-1559 fees, which a batch needs');
  }
  const batch = buildBatch(options, account.address);
  const transaction = { chain: null, ...batch, nonce: options.nonce, chainId: options.chainId, ...fees };
  // a wallet that is delegated already sends an ordinary transaction to itself
  if (!options.delegate) {
    return toSignedTransfer(await walletClient.signTransaction(await walletClient.prepareTransactionRequest(transaction)), options.chainId);
  }
  // The gas is estimated here, with an authorization that is valid on the chain as it is now. The one the
  // transaction carries names the nonce after its own, and when other transfers are signed in front of it
  // that is not the wallet's next nonce yet: an estimate with it would run the call on a wallet without code,
  // come out far too low, and the mined batch would run out of gas.
  const client = getPublicClient(options.rpcUrl);
  const currentNonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
  const estimate = await client.estimateGas({ account, ...batch, authorizationList: [await signBatchAuthorization(options, currentNonce)] });
  const request = await walletClient.prepareTransactionRequest({
    ...transaction,
    type: 'eip7702',
    gas: withBatchMargin(estimate),
    authorizationList: [await signBatchAuthorization(options, options.nonce)],
  });
  return toSignedTransfer(await walletClient.signTransaction(request), options.chainId);
};

// the signed transaction with its hash, refused when it was not signed for the chain it is meant for
const toSignedTransfer = (raw: Hex, chainId: number): SignedTransfer => {
  if (parseTransaction(raw).chainId !== chainId) {
    throw Error(`the transaction was not signed for chain id ${chainId}. Nothing was sent`);
  }
  return { hash: keccak256(raw), raw };
};

// A transfer signed here and not sent yet. Its hash is known before the RPC has seen it, so it can
// be saved first: a broadcast whose response is lost then leaves a record of what may be in the
// mempool, and `raw` can be sent again without signing a second transaction.
export interface SignedTransfer {
  hash: Hash;
  raw: Hex;
}

// A tip and its fee are signed back to back, before either is mined. `nonce` pins the transaction's
// place in the sender's queue: left to the RPC, the second could read a pending count that does not
// include the first yet and take the same nonce. Refuses to sign unless the RPC reports the token's chain id.
export const signTransfer = async (options: TransferOptions & { privateKey: Hex; nonce: number; fees?: GasFees }): Promise<SignedTransfer> => {
  await ensureRpcChainId(options.rpcUrl, options.token.chainId);
  const account = privateKeyToAccount(options.privateKey);
  const walletClient = createWalletClient({ account, transport: http(options.rpcUrl) });
  // the fees a simulation priced the transfer at, where one was just made; read now for a transfer signed later
  const fees = options.fees ?? (await getFees(getPublicClient(options.rpcUrl)));
  const request = await walletClient.prepareTransactionRequest({
    chain: null,
    ...buildTransfer(options, account.address),
    nonce: options.nonce,
    chainId: options.token.chainId,
    ...fees,
  });
  const raw = await walletClient.signTransaction(request);
  // an RPC that answered another chain id while signing would have the transaction signed for that chain
  if (parseTransaction(raw).chainId !== options.token.chainId) {
    throw Error(`the transaction was not signed for chain id ${options.token.chainId}. Nothing was sent`);
  }
  return { hash: keccak256(raw), raw };
};

// Only the RPC's "no such transaction" answer is no. A rate limit, a timeout or a backend error says
// nothing about the transaction, and reading it as unknown could drop one that was sent.
const isKnown = (client: PublicClient, hash: Hash): Promise<boolean> =>
  client.getTransaction({ hash }).then(
    () => true,
    (error: unknown) => {
      if (error instanceof TransactionNotFoundError) {
        return false;
      }
      throw error;
    },
  );

// Makes sure the RPC has a signed transfer: nothing is done when it already knows it, pending or mined,
// so this is safe to run again after a failure or a reload. A plain transfer is what tipping/v1
// verifies: the Transfer event, or for the native coin the transaction itself. Rejects with the RPC's
// error, which does not say whether the transaction was taken: see isTransferDead.
export const ensureBroadcast = async (rpcUrl: string, { hash, raw }: SignedTransfer): Promise<void> => {
  const client = getPublicClient(rpcUrl);
  if (await isKnown(client, hash)) {
    return;
  }
  try {
    await client.sendRawTransaction({ serializedTransaction: raw });
  } catch (error) {
    // another node of the RPC already had it, or it was mined in between
    if (
      /already known|(?<!un)known transaction|already imported/i.test(String((error as { details?: string; message?: string })?.details ?? (error as Error)?.message)) ||
      // an unclear answer here must not hide the error that is being handled
      (await isKnown(client, hash).catch(() => false))
    ) {
      return;
    }
    throw error;
  }
};

export const isTransactionKnown = (rpcUrl: string, hash: string): Promise<boolean> => isKnown(getPublicClient(rpcUrl), hash as Hash);

interface TipSender {
  chainId: number;
  senderAddress?: string;
  txRaw?: string;
  fees?: { raw?: string }[];
}

// Records saved before wallet rotation had no sender field. Their signed tip or first signed fee
// identifies the legacy sender even after a rotation. Without a signed transaction they hold no nonce.
export const getPendingTipSenderAddress = async (tip: TipSender): Promise<string | undefined> => {
  if (typeof tip.senderAddress === 'string') return tip.senderAddress.toLowerCase();
  const raw = tip.txRaw ?? tip.fees?.find((fee) => fee?.raw)?.raw;
  if (!raw) return undefined;
  try {
    return (await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerialized })).toLowerCase();
  } catch {
    // A corrupt record must not block every sender on its chain.
    return undefined;
  }
};

// Nonces belong to one sending address on one chain, regardless of the account's current wallet.
export const getTipsSharingNonces = async <T extends TipSender>(tip: TipSender, saved: T[]): Promise<T[]> => {
  const sender = await getPendingTipSenderAddress(tip);
  if (!sender) return [];
  const sameChain = saved.filter((other) => other.chainId === tip.chainId);
  const senders = await Promise.all(sameChain.map(getPendingTipSenderAddress));
  return sameChain.filter((_, index) => senders[index] === sender);
};

// The nonce a signed transaction takes
export const getSignedNonce = (raw: string): number => parseTransaction(raw as Hex).nonce ?? 0;

// The nonce the sender's next transaction takes once this one is mined. A transaction that carries the
// sender's own authorization, as the first batch of a wallet does, uses two: its own, and the one after it
// for the authorization. A pending count does not show the second while the transaction waits to be mined.
export const getNonceAfter = (raw: string): number => {
  const transaction = parseTransaction(raw as Hex);
  return (transaction.nonce ?? 0) + 1 + (transaction.authorizationList?.length ?? 0);
};

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// Whether a signed transfer can never be mined: another transaction of its sender has used its nonce. An
// error from the RPC does not prove this, since an RPC answering from several nodes can refuse a transaction
// another node took or mined; only a used nonce does. And the node that counts nonces can be ahead of the one
// that is asked for the transaction, so a transaction not found is looked for again before it is given up on.
export const isTransferDead = async (rpcUrl: string, { hash, raw }: SignedTransfer, from: string, retryDelay = 5000): Promise<boolean> => {
  const client = getPublicClient(rpcUrl);
  if ((await client.getTransactionCount({ address: from as Address, blockTag: 'latest' })) <= getSignedNonce(raw)) {
    return false;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await isKnown(client, hash)) {
      return false;
    }
    if (attempt < 3) {
      await sleep(retryDelay);
    }
  }
  return true;
};

// the nonce the next transaction of this address takes, counting those still waiting to be mined
export const getPendingNonce = (rpcUrl: string, address: string): Promise<number> =>
  getPublicClient(rpcUrl).getTransactionCount({ address: address as Address, blockTag: 'pending' });

interface ExpectedTransfer {
  // the token contract the Transfer event comes from
  token: string;
  to: string;
  amount: bigint;
}

// The transaction was mined and did not do what it should: it reverted, or moved nothing. Any other
// rejection of waitForTransaction (a timeout, an RPC error) says nothing about the transaction.
export class TransferFailedError extends Error {}

// rejects when a successful receipt does not hold the expected Transfer
const assertTransferred = (receipt: { logs: { address: string; topics: readonly Hex[]; data: Hex }[] }, hash: string, expectedTransfer: ExpectedTransfer | undefined) => {
  if (!expectedTransfer) {
    return;
  }
  // what the token's Transfer events say reached the receiver, the largest of them
  const received = receipt.logs.flatMap((log) =>
    log.address.toLowerCase() === expectedTransfer.token.toLowerCase() &&
    log.topics[0] === transferTopic &&
    // an ERC-20 Transfer has 3 topics and its amount in data; an ERC-721-shaped log (4 topics, or empty
    // data) must be skipped, not decoded: BigInt('0x') throws and would make the wait indeterminate
    log.topics.length === 3 &&
    log.data !== '0x' &&
    topicAddress(log.topics[2]) === expectedTransfer.to.toLowerCase()
      ? [BigInt(log.data)]
      : [],
  );
  if (!received.some((amount) => amount >= expectedTransfer.amount)) {
    const most = received.reduce((largest, amount) => (amount > largest ? amount : largest), 0n);
    // a token that takes a cut on every transfer delivers less than was sent, and sending again does the same
    throw new TransferFailedError(
      most > 0n
        ? `transaction ${hash} moved ${most} base units to ${expectedTransfer.to}, short of the ${expectedTransfer.amount} sent: the token takes a cut on transfers, so it can't pay an exact amount`
        : `transaction ${hash} succeeded but moved nothing to ${expectedTransfer.to}`,
    );
  }
};

// Resolves once the transaction is mined and has `confirmations`, its own block counted, and rejects if
// it reverted. With `expectedTransfer` it also rejects when the receipt holds no such Transfer: some
// tokens return false instead of reverting, so the transaction succeeds and nothing moves.
export const waitForTransaction = async (rpcUrl: string, hash: string, expectedTransfer?: ExpectedTransfer, confirmations = 1): Promise<void> => {
  const client = getPublicClient(rpcUrl);
  const receipt = await client.waitForTransactionReceipt({ hash: hash as Hash });
  // a transaction of the same nonce that replaced it is a different transaction, mined or not
  if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    throw new TransferFailedError(`transaction ${hash} was replaced by ${receipt.transactionHash}`);
  }
  if (receipt.status !== 'success') {
    throw new TransferFailedError(`transaction ${hash} reverted`);
  }
  assertTransferred(receipt, hash, expectedTransfer);
  if (confirmations > 1) {
    // No time limit: a community can ask for a depth that takes many minutes, and the payment is already
    // made. A wait that is cut short by a reload is picked up again by "continue".
    const deep = await client.waitForTransactionReceipt({ hash: hash as Hash, confirmations, timeout: 0 });
    if (deep.transactionHash.toLowerCase() !== hash.toLowerCase() || deep.status !== 'success') {
      throw new TransferFailedError(`transaction ${hash} did not stay in the chain`);
    }
    // after a reorganization the same transaction can be mined again in another block and move nothing there
    assertTransferred(deep, hash, expectedTransfer);
  }
};

export const signWalletMessage = (privateKey: Hex, message: string): Promise<Hex> => privateKeyToAccount(privateKey).signMessage({ message });

export interface OnChainTipCheck {
  mined: boolean;
  succeeded: boolean;
  // sent by one of the tipper's proven wallets: the transaction's own sender, not a Transfer's
  sentByTipper: boolean;
  // ends with the parent binding of the tipped comment
  hasBinding: boolean;
  // carries the transfer the record names: that token, between those wallets, in exactly that amount
  matchesTip: boolean;
}

// the same facts about the transaction that carries one fee of the record
export interface OnChainFeeCheck extends OnChainTipCheck {
  // the address the fee was paid to, in lowercase
  recipient: string;
}

interface ReadTransaction {
  from: string;
  to: string | undefined;
  value: bigint;
  input: string;
  succeeded: boolean;
  blockNumber: bigint;
  logs: { address: string; topics: readonly Hex[]; data: Hex }[];
}

// A transaction with its receipt, or undefined when it is not mined
const readTransaction = async (client: PublicClient, hash: Hash): Promise<ReadTransaction | undefined> => {
  // only "no receipt yet" means not mined: a rate limit or a timeout says nothing about the transaction
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) {
      return undefined;
    }
    throw error;
  });
  if (!receipt) {
    return undefined;
  }
  const transaction = await client.getTransaction({ hash });
  return {
    from: transaction.from.toLowerCase(),
    to: transaction.to?.toLowerCase(),
    value: transaction.value,
    input: transaction.input,
    succeeded: receipt.status === 'success',
    blockNumber: receipt.blockNumber,
    logs: receipt.logs,
  };
};

// One Transfer event of a token contract, or undefined when the log is not one of that shape. ERC-20
// and ERC-721 emit the same event and differ in its last argument: ERC-20 has two indexed arguments and
// the value in data, ERC-721 three and no data. The other standard's event on the same contract is not
// this transfer, and decoding it would throw.
const readTransferLog = (
  log: ReadTransaction['logs'][number],
  token: string,
  type: 'erc20' | 'erc721',
): { from: string; to: string; amountOrTokenId: bigint } | undefined => {
  if (log.address.toLowerCase() !== token || log.topics[0] !== transferTopic) {
    return undefined;
  }
  if (type === 'erc721') {
    return log.topics.length === 4 && log.topics[3]
      ? { from: topicAddress(log.topics[1]), to: topicAddress(log.topics[2]), amountOrTokenId: BigInt(log.topics[3]) }
      : undefined;
  }
  return log.topics.length === 3 && log.data !== '0x'
    ? { from: topicAddress(log.topics[1]), to: topicAddress(log.topics[2]), amountOrTokenId: BigInt(log.data) }
    : undefined;
};

const notMined: OnChainTipCheck = { mined: false, succeeded: false, sentByTipper: false, hasBinding: false, matchesTip: false };

export interface OnChainTipResult {
  tip: OnChainTipCheck;
  // one per fee of the record, in its order
  fees: OnChainFeeCheck[];
  // How deep the shallowest transaction of the record is, its own block counted. undefined when one is
  // not mined or the chain's head could not be read.
  confirmations?: number;
}

// Checks a tip record against its chain, as BSIP-24 verifies one: the tip's transaction and the one
// that carries each fee are mined, succeeded, sent by a wallet the tipper proved and end with the
// parent binding, and each carries what the record says. `senders` are the wallets the tipper has
// proven, `recipients` those the tipped author has proven and the tipper has not, and `parentBinding`
// is the tipped comment's. The community's current options are not applied: they can change after a tip
// was accepted. Rejects with the RPC's own error when the chain cannot be reached or reports another
// chain id.
export const checkTipOnChain = async (rpcUrl: string, tip: Tip, senders: string[], recipients: string[], parentBinding: Hex): Promise<OnChainTipResult> => {
  await ensureRpcChainId(rpcUrl, tip.chainId);
  const client = getPublicClient(rpcUrl);
  const tipperWallets = senders.map((sender) => sender.toLowerCase());
  const recipientWallets = recipients.map((recipient) => recipient.toLowerCase());
  const tipHash = tip.txHash.toLowerCase();
  // two fees can share a transaction, with each other or with the tip, and it is read once
  const hashes = [...new Set([tipHash, ...tip.fees.map((fee) => fee.txHash.toLowerCase())])];
  const read = await Promise.all(hashes.map((hash) => readTransaction(client, hash as Hash)));
  const getTransaction = (hash: string) => read[hashes.indexOf(hash.toLowerCase())];
  const suffix = parentBinding.substring(2).toLowerCase();
  const getFacts = (transaction: ReadTransaction, matchesTip: boolean): OnChainTipCheck => ({
    mined: true,
    succeeded: transaction.succeeded,
    sentByTipper: tipperWallets.includes(transaction.from),
    hasBinding: transaction.input.toLowerCase().endsWith(suffix),
    matchesTip,
  });

  const from = tip.from.toLowerCase();
  const to = tip.to.toLowerCase();
  const tipTransaction = getTransaction(tipHash);
  // the position of the tip's own Transfer event, which no fee of the same transaction can be
  let tipLog: number | undefined;
  let tipCheck = notMined;
  if (tipTransaction) {
    let matchesTip: boolean;
    if (tip.type === 'native') {
      // a direct send, of exactly the amount and of more than nothing
      matchesTip = tipTransaction.from === from && tipTransaction.to === to && tip.amount !== undefined && tip.amount > 0n && tipTransaction.value === tip.amount;
    } else {
      const { type } = tip;
      const token = tip.token?.toLowerCase() ?? '';
      // The tip is the first Transfer of the token between any wallet of the tipper and any wallet of the
      // tipped author, since the tip comes first in a shared transaction. The record must name that event,
      // or a record could name a later, larger transfer as the tip and the real tip as its fee.
      tipLog = tipTransaction.logs.findIndex((log) => {
        const transfer = readTransferLog(log, token, type);
        return transfer !== undefined && tipperWallets.includes(transfer.from) && recipientWallets.includes(transfer.to);
      });
      const transfer = tipLog === -1 ? undefined : readTransferLog(tipTransaction.logs[tipLog], token, type);
      matchesTip =
        transfer !== undefined &&
        transfer.from === from &&
        transfer.to === to &&
        // as numbers: a token id written with leading zeros is the same token
        (type === 'erc721'
          ? tip.tokenId !== undefined && /^\d+$/.test(tip.tokenId) && transfer.amountOrTokenId === BigInt(tip.tokenId)
          : transfer.amountOrTokenId === tip.amount);
    }
    tipCheck = getFacts(tipTransaction, matchesTip);
  }

  const fees = tip.fees.map((fee): OnChainFeeCheck => {
    const recipient = fee.recipient.toLowerCase();
    const feeHash = fee.txHash.toLowerCase();
    const transaction = getTransaction(feeHash);
    if (!transaction) {
      return { ...notMined, recipient };
    }
    let matchesTip: boolean;
    if (fee.token) {
      const token = fee.token.toLowerCase();
      // any Transfer of that amount to the recipient that is not the tip's own event. A burned fee to the
      // zero address is this same event.
      matchesTip = transaction.logs.some((log, position) => {
        const transfer = readTransferLog(log, token, 'erc20');
        return (
          transfer !== undefined &&
          !(feeHash === tipHash && position === tipLog) &&
          tipperWallets.includes(transfer.from) &&
          transfer.to === recipient &&
          transfer.amountOrTokenId === fee.amount
        );
      });
    } else {
      // a native fee is always a transaction of its own
      matchesTip = feeHash !== tipHash && transaction.to === recipient && transaction.value === fee.amount;
    }
    return { ...getFacts(transaction, matchesTip), recipient };
  });

  // a head that can't be read leaves the depth unknown, and the check itself stands
  const allMined = read.every((transaction) => transaction !== undefined);
  const head = allMined ? await client.getBlockNumber({ cacheTime: 0 }).catch(() => undefined) : undefined;
  const newestBlock = read.reduce<bigint>((newest, transaction) => (transaction && transaction.blockNumber > newest ? transaction.blockNumber : newest), 0n);
  return { tip: tipCheck, fees, ...(head !== undefined && { confirmations: Number(head - newestBlock) + 1 }) };
};
