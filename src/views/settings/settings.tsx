import { useMemo, useState, useEffect } from 'react';
import styles from './settings.module.css';
import { useAccount, useAccounts, setAccount, createAccount, deleteAccount, useResolvedAuthorAddress } from '@bitsocial/bitsocial-react-hooks';
import type { Account } from '@bitsocial/bitsocial-react-hooks';
import stringify from 'json-stringify-pretty-compact';
import useTheme, { themes, useCustomCss } from '../../hooks/use-theme';
import NftAvatar from './nft-avatar';
import CryptoWallets from './crypto-wallets';
import InAppWallet from './in-app-wallet';

const Theme = () => {
  const [theme, setTheme] = useTheme();
  return (
    <div>
      <div>theme:</div>
      <select aria-label='Theme' value={theme} onChange={(e) => setTheme(e.target.value)}>
        {themes.map((themeName) => (
          <option key={themeName} value={themeName}>
            {themeName}
          </option>
        ))}
      </select>
    </div>
  );
};

const CustomCss = () => {
  const [customCss, setCustomCss] = useCustomCss();
  const [draft, setDraft] = useState<string>();
  return (
    <div>
      <label htmlFor='custom-css'>custom CSS, applied after the theme:</label>
      <textarea
        id='custom-css'
        autoCorrect='off'
        spellCheck={false}
        rows={4}
        placeholder={':root .dark { --light1: orange; }'}
        value={draft ?? customCss}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button onClick={() => setCustomCss(draft ?? customCss)}>save</button>{' '}
      <button
        onClick={() => {
          setDraft(undefined);
          setCustomCss('');
        }}
      >
        reset
      </button>
    </div>
  );
};

const BitbonesSettings = () => {
  return (
    <div className={styles.bitbonesSettings}>
      {/*<div><input onChange={(e) => setNonImagesInCatalog(e.target.checked)} checked={nonImagesInCatalog} type='checkbox' id='nonImagesInCatalog'/ ><label for='nonImagesInCatalog'>non images in catalog</label></div>*/}
    </div>
  );
};

const AuthorAddress = () => {
  const account = useAccount();
  const { resolvedAddress, state, error } = useResolvedAuthorAddress({ author: account?.author, cache: false });
  let helpText: string | undefined = '';
  if (resolvedAddress) {
    if (resolvedAddress === account?.signer?.address) {
      helpText = 'crypto name set correctly';
    } else {
      helpText = `failed: crypto name text record 'bitsocial' set to wrong public key (set to ${resolvedAddress} instead of ${account?.signer?.address})`;
    }
  }
  if (state === 'succeeded') {
    if (!resolvedAddress) {
      helpText = `failed: crypto name text record 'bitsocial' not set`;
    }
  } else if (state === 'failed') {
    helpText = `failed resolving crypto name with error: ${error?.message}`;
  } else {
    if (helpText) {
      helpText += ', ';
    }
    helpText += state + '...';
  }

  // default ipfs author address, do nothing
  if (account?.author?.address?.startsWith('12D3KooW')) {
    helpText = undefined;
  }

  const [inputValue, setInputValue] = useState<string>();

  const save = () => {
    if (!inputValue) {
      return alert('no changes');
    }
    setAccount({ ...account, author: { ...account?.author, address: inputValue } });
    alert(`saved`);
  };

  return (
    <div>
      <div>address:</div>
      <input aria-label='Author address' defaultValue={account?.author?.address} onChange={(e) => setInputValue(e.target.value)} />
      <button onClick={save}>save</button> <span>{helpText}</span>
    </div>
  );
};

const AccountSettings = () => {
  const account = useAccount();
  const { accounts } = useAccounts();
  const accountJson = useMemo(
    () => stringify({ account: { ...account, pkc: undefined, karma: undefined, karmaByCommunity: undefined, unreadNotificationCount: undefined } }),
    [account],
  );

  const [text, setText] = useState('');

  // set the initial account json
  useEffect(() => {
    setText(accountJson);
  }, [accountJson]);

  const saveAccount = async () => {
    try {
      const oldAccount = account;
      const { karma: _karma, karmaByCommunity: _karmaByCommunity, ...newAccount }: Account = JSON.parse(text).account;
      // force keeping the same id, makes it easier to copy paste
      await setAccount({ ...newAccount, id: account?.id });
      alert(`saved`);

      // editing pkcOptions requires a page reload
      if (JSON.stringify(oldAccount.pkcOptions) !== JSON.stringify(newAccount.pkcOptions)) {
        window.location.reload();
      }
    } catch (e) {
      console.warn(e);
      // catch clause variables are typed unknown, JSON.parse and setAccount only reject with an Error here
      alert(`failed editing account: ${(e as Error).message}`);
    }
  };

  const shortAddress = account?.author?.shortAddress?.toLowerCase?.().substring(0, 8) || '';
  const [deleting, setDeleting] = useState(false);
  const _deleteAccount = async () => {
    const accountName = account?.name;
    if (!accountName) {
      return;
    }
    if (!window.confirm(`delete account u/${shortAddress} and its private key permanently? copy the account json first to keep a backup.`)) {
      return;
    }
    // the button re-targets the next active account as soon as this one is gone
    setDeleting(true);
    try {
      // deleting the last account leaves no active account, so create its replacement first:
      // if that fails nothing is deleted, and the library activates it once this one is gone
      if (accounts.length <= 1) {
        await createAccount();
      }
      console.log('deleting account...');
      await deleteAccount(accountName);
    } catch (e) {
      console.warn(e);
      alert(`failed deleting account: ${(e as Error).message}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <div>account:</div>
      <textarea aria-label='Account JSON' onChange={(e) => setText(e.target.value)} autoCorrect='off' rows={32} value={text} />
      <button onClick={saveAccount}>save</button>
      <button disabled={deleting} onClick={_deleteAccount}>
        delete account u/{shortAddress}
      </button>
    </div>
  );
};

function Settings() {
  return (
    <div className={styles.settings}>
      <Theme />
      <CustomCss />
      <BitbonesSettings />
      <AuthorAddress />
      <NftAvatar />
      <CryptoWallets />
      <InAppWallet />
      <AccountSettings />
    </div>
  );
}

export default Settings;
