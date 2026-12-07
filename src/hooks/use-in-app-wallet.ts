import { setAccount, useAccount } from '@bitsocial/bitsocial-react-hooks';
import type { Account, Wallet } from '@bitsocial/bitsocial-react-hooks';
import accountsStore from '@bitsocial/bitsocial-react-hooks/dist/stores/accounts/index.js';
import { useEffect } from 'react';
import type { Hex } from 'viem';
import {
  getEthPrivateKeyFromSignerPrivateKey,
  getKeyAddressFromPublicKey,
  getWalletMessageToSign,
  getWalletProofError,
  normalizeWalletSignature,
  walletSignatureType,
} from '../lib/tipping';
import { getWalletAddress, signWalletMessage } from '../lib/tipping-chain';

interface InAppWallet {
  privateKey: Hex;
  address: string;
}

const inAppWallets = new Map<string, InAppWallet>();

// The wallet bitbones holds the key of: the account's own signing key used as an Ethereum key. The
// hooks library links this wallet to every account it generates, as author.wallets.eth.
export const getInAppWallet = (account: Account | undefined): InAppWallet | undefined => {
  const signerPrivateKey: unknown = account?.signer?.privateKey;
  if (typeof signerPrivateKey !== 'string') {
    return undefined;
  }
  let wallet = inAppWallets.get(signerPrivateKey);
  if (!wallet) {
    const privateKey = getEthPrivateKeyFromSignerPrivateKey(signerPrivateKey);
    if (!privateKey) {
      return undefined;
    }
    try {
      wallet = { privateKey, address: getWalletAddress(privateKey) };
    } catch {
      // not a key of the curve, such as the all-zero seed of a restored account: it has no in-app wallet
      return undefined;
    }
    inAppWallets.set(signerPrivateKey, wallet);
  }
  return wallet;
};

// The account as the store holds it now. A hook's account is the one of its last render, and anything
// awaited since may have changed it: an account saved from such a copy would undo that change.
export const getCurrentAccount = (accountId: string | undefined): Account | undefined => (accountId ? accountsStore.getState().accounts[accountId] : undefined);

// Changes the wallets of an account as it is now, and nothing else of it.
export const setAccountWallets = async (accountId: string | undefined, change: (wallets: Record<string, Wallet>) => Record<string, Wallet>): Promise<void> => {
  const current = getCurrentAccount(accountId);
  if (!current) {
    throw Error('the account no longer exists');
  }
  await setAccount({ ...current, author: { ...current.author, wallets: change(current.author?.wallets ?? {}) } });
};

// the key address a wallet proof names: the account's signing key, never author.address
export const getAccountKeyAddress = (account: Account | undefined): string | undefined =>
  (typeof account?.signer?.publicKey === 'string' ? getKeyAddressFromPublicKey(account.signer.publicKey) : undefined) ?? account?.signer?.address;

const isSameAddress = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

const signInAppWallet = async (account: Account, inAppWallet: InAppWallet): Promise<Wallet> => {
  const keyAddress = getAccountKeyAddress(account);
  if (!keyAddress) {
    throw Error('account has no signing key');
  }
  const timestamp = Math.floor(Date.now() / 1000);
  // stored in the one encoding a proof may have, whatever the signer returned
  const signature = normalizeWalletSignature(await signWalletMessage(inAppWallet.privateKey, getWalletMessageToSign(keyAddress, inAppWallet.address, timestamp)));
  if (!signature) {
    throw Error('the wallet returned a signature that is not 65 bytes');
  }
  return { address: inAppWallet.address, timestamp, signature: { signature, type: walletSignatureType } };
};

// the key the in-app wallet is published under when the account publishes it under none: `eth`,
// or `evm` when the account already publishes another wallet as `eth`
const getInAppWalletKey = (wallets: Record<string, Wallet> | undefined): string => (wallets?.eth ? 'evm' : 'eth');

// whether the account publishes a valid proof of the in-app wallet, under any author.wallets key
export const isInAppWalletProven = (account: Account | undefined): boolean => {
  const inAppWallet = getInAppWallet(account);
  const keyAddress = getAccountKeyAddress(account);
  const wallets: Record<string, Wallet> = account?.author?.wallets ?? {};
  if (!inAppWallet) {
    return false;
  }
  for (const wallet of Object.values(wallets)) {
    if (isSameAddress(wallet?.address, inAppWallet.address) && !getWalletProofError(wallet, keyAddress)) {
      return true;
    }
  }
  return false;
};

// A tip's sender must be an address the tipper has proven, and tips are sent from the in-app wallet,
// so this makes sure the account publishes a valid proof of it. Which author.wallets key it sits
// under does not matter. Resolves to the in-app wallet address.
export const ensureInAppWallet = async (callerAccount: Account | undefined): Promise<string> => {
  // The account as it is now, not the caller's copy, which can be from before a confirm dialog: a wallet the
  // user saved in the meantime decides which key is free, and must not be replaced by this one.
  const account = getCurrentAccount(callerAccount?.id) ?? callerAccount;
  // The caller goes on to sign with the key of its own copy. If the account's key was replaced meanwhile,
  // the wallet proven here would be another one than the wallet that pays, and the tip could not be claimed.
  if (account?.signer?.privateKey !== callerAccount?.signer?.privateKey) {
    throw Error("this account's key was changed while the tip was prepared. Nothing was sent: start the tip again.");
  }
  const inAppWallet = getInAppWallet(account);
  if (!account || !inAppWallet) {
    throw Error('this account has no in-app wallet');
  }
  if (isInAppWalletProven(account)) {
    return inAppWallet.address;
  }
  const wallets: Record<string, Wallet> | undefined = account.author?.wallets;
  // an entry of the in-app wallet whose proof no longer verifies is replaced where it is
  const key = Object.keys(wallets ?? {}).find((key) => isSameAddress(wallets?.[key]?.address, inAppWallet.address)) ?? getInAppWalletKey(wallets);
  if (wallets?.[key] && !isSameAddress(wallets[key].address, inAppWallet.address)) {
    throw Error(`this account already publishes other wallets as eth and evm. Remove one in settings so the in-app wallet ${inAppWallet.address} can be published`);
  }
  const wallet = await signInAppWallet(account, inAppWallet);
  // written into the account as it is now: signing was awaited, and the account may have been edited meanwhile
  await setAccountWallets(account.id, (current) => ({ ...current, [key]: wallet }));
  return inAppWallet.address;
};

// one migration at a time per account, since setAccount replaces the whole account
const migratingAccountIds = new Set<string>();

// Wallet proofs used to be signed over other strings. Every proof of the in-app wallet that no
// longer verifies is signed again here, because the app holds its key. A wallet linked by hand
// can't be signed for, so the wallet settings mark it instead.
export const useWalletProofMigration = (): void => {
  const account = useAccount();
  const accountId: string | undefined = account?.id;
  const wallets: Record<string, Wallet> | undefined = account?.author?.wallets;
  useEffect(() => {
    const inAppWallet = getInAppWallet(account);
    if (!accountId || !wallets || !inAppWallet || migratingAccountIds.has(accountId)) {
      return;
    }
    migratingAccountIds.add(accountId);
    (async () => {
      const keyAddress = getAccountKeyAddress(account);
      const resigned: Record<string, Wallet> = {};
      for (const [key, wallet] of Object.entries(wallets)) {
        if (isSameAddress(wallet?.address, inAppWallet.address) && getWalletProofError(wallet, keyAddress)) {
          resigned[key] = await signInAppWallet(account, inAppWallet);
        }
      }
      if (Object.keys(resigned).length) {
        // Only the re-signed entries change, in the account as it is now, and only those still there with
        // the same address: an edit made while the proofs were signed is kept.
        await setAccountWallets(accountId, (current) => ({
          ...current,
          ...Object.fromEntries(Object.entries(resigned).filter(([key, wallet]) => isSameAddress(current[key]?.address, wallet.address))),
        }));
      }
    })()
      .catch((error) => console.warn('failed re-signing the in-app wallet', error))
      .finally(() => migratingAccountIds.delete(accountId));
    // the account object changes on every store update, its id and wallets are what this depends on
    // eslint-disable-next-line react/exhaustive-deps
  }, [accountId, wallets]);
};
