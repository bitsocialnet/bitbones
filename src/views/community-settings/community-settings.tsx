import { useMemo, useState, useEffect } from 'react';
import styles from './community-settings.module.css';
import { useCommunity, usePublishCommunityEdit, deleteCommunity } from '@bitsocial/bitsocial-react-hooks';
import type { Challenge, ChallengeVerification, Comment, PublishCommunityEditOptions } from '@bitsocial/bitsocial-react-hooks';
import stringify from 'json-stringify-pretty-compact';
import { useParams, useNavigate } from 'react-router-dom';
import { alertChallengeVerificationFailed } from '../../lib/utils';
import useChallenges from '../../hooks/use-challenges';
import { showError } from '../../hooks/use-errors';
import ChallengeBuilder from './challenge-builder';
import { useCommunityIdentifier } from '../../hooks/use-community-identifier';
import { getCommunityEditable } from '../../lib/community-editable';

// don't publish props that haven't changed, saves bandwidth and avoids uneditable props
const getEditedPropsOnly = (original: Record<string, unknown>, edited: Record<string, unknown>): Record<string, unknown> => {
  const editedProps: Record<string, unknown> = {};
  const allProps = new Set([...Object.keys(original), ...Object.keys(edited)]);
  for (const prop of allProps) {
    if (original[prop] === undefined && edited[prop] === undefined) {
      continue;
    }
    // remove prop
    else if (edited[prop] === undefined) {
      editedProps[prop] = null;
    }
    // add prop
    else if (original[prop] === undefined) {
      editedProps[prop] = edited[prop];
    }
    // edit prop
    else if (JSON.stringify(original[prop]) !== JSON.stringify(edited[prop])) {
      editedProps[prop] = edited[prop];
    }
  }
  return editedProps;
};

const tryJsonParse = (string: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(string);
  } catch (e) {}
};

function CommunitySettings() {
  const { addChallenge } = useChallenges();
  const navigate = useNavigate();
  const { communityAddress } = useParams();
  const communityIdentifier = useCommunityIdentifier(communityAddress);
  const community = useCommunity(communityIdentifier ? { community: communityIdentifier } : undefined);
  const editable = useMemo(() => getCommunityEditable(community), [community]);
  const communityEditable = {
    ...editable,
    // could be useful to show public community.challenges data if private community.settings.challenges isn't defined
    challenges: !community?.settings ? community?.challenges : undefined,
  };
  const communityJson = useMemo(() => stringify(editable), [editable]);

  const [text, setText] = useState('');
  const editedCommunity: Record<string, unknown> = tryJsonParse(text) || {};

  // typed as the library's loose PublishCommunityEditOptions bag: UsePublishCommunityEditOptions
  // declares onChallenge/onChallengeVerification as returning Promise<void>, but the library calls
  // them synchronously and discards the result, so these sync handlers do not fit the stricter type.
  const { publishCommunityEdit } = usePublishCommunityEdit({
    ...getEditedPropsOnly(communityEditable, editedCommunity),
    communityAddress,
    onChallenge: (...args: [Challenge, Comment?]) => addChallenge([...args, community]),
    // publishCommunityEdit() resolves before a remote community answers and never rejects, so report
    // the result from the verification (the library fakes a successful one for local edits) and errors
    onChallengeVerification: (challengeVerification: ChallengeVerification, communityEdit?: Comment) => {
      if (challengeVerification?.challengeSuccess) {
        alert(`saved`);
      } else {
        alertChallengeVerificationFailed(challengeVerification, communityEdit);
      }
    },
    onError: (error: Error) => showError('publishCommunityEdit', error),
  } as PublishCommunityEditOptions);

  // set the initial community json
  useEffect(() => {
    setText(communityJson);
  }, [communityJson]);

  const saveCommunity = async () => {
    try {
      // test parsing the options before saving
      JSON.parse(text);

      await publishCommunityEdit();
    } catch (e) {
      showError('publishCommunityEdit', e);
    }
  };

  const [deleteButtonDisabled, setDeleteButtonDisabled] = useState(false);
  const _deleteCommunity = async () => {
    const confirmed = window.confirm(`delete ${communityAddress} permanently?`);
    if (!confirmed) {
      return;
    }
    try {
      setDeleteButtonDisabled(true);
      console.log(`deleting ${communityAddress}...`);
      await deleteCommunity(communityAddress!);
      console.log(`deleted ${communityAddress}`);
      navigate(`/communities`, { replace: true });
    } catch (e) {
      console.warn(e);
      alert(`failed deleting community: ${(e as Error).message}`);
    } finally {
      setDeleteButtonDisabled(false);
    }
  };

  return (
    <div className={styles.settings}>
      <ChallengeBuilder />
      <textarea onChange={(e) => setText(e.target.value)} autoCorrect='off' rows={24} value={text} />
      <button onClick={saveCommunity}>save</button>
      <button disabled={deleteButtonDisabled} onClick={_deleteCommunity}>
        delete {community?.shortAddress}
      </button>
    </div>
  );
}

export default CommunitySettings;
