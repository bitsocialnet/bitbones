import { useAccount } from '@bitsocial/bitsocial-react-hooks';
import useDefaultCommunities from '../../../hooks/use-default-communities';
import getShortAddress from '../../../lib/get-short-address';
import { useMemo } from 'react';
import { useParams } from 'react-router-dom';

export const isLink = (content?: string): boolean => {
  if (!content) {
    return false;
  }
  content = content.trim();
  if (
    // starts with https://
    /^https:\/\//i.test(content) &&
    // doesn't contain spaces or line breaks
    !/[ \n]/.test(content)
  ) {
    return true;
  }
  return false;
};

// one option of the submit menu's community select
export interface SubmitCommunity {
  address: string;
  displayAddress: string;
}

export const useDefaultAndSubscriptionsCommunities = (selectedCommunityAddress?: string): SubmitCommunity[] => {
  const { communityAddress: communityAddressParam } = useParams<{ communityAddress?: string }>();
  // undefined until the accounts are read from storage, which a click on "submit" right after load can beat
  const subscriptions: string[] | undefined = useAccount()?.subscriptions;
  const defaultCommunities = useDefaultCommunities();
  return useMemo(() => {
    const communities: Record<string, SubmitCommunity> = {};
    // add community from params first so easily visible
    if (communityAddressParam) {
      communities[communityAddressParam] = { address: communityAddressParam, displayAddress: communityAddressParam };
    }
    for (const address of subscriptions ?? []) {
      communities[address] = { address, displayAddress: getShortAddress(address) };
    }
    for (const community of defaultCommunities) {
      if (!community.address) {
        continue;
      }
      communities[community.address] = { address: community.address, displayAddress: community.address };
      if (!community.address.includes('.')) {
        communities[community.address].displayAddress = getShortAddress(community.address);
        if (community.title) {
          communities[community.address].displayAddress += ` ${community.title}`;
        }
        if (communities[community.address].displayAddress.length > 40) {
          communities[community.address].displayAddress = communities[community.address].displayAddress.substring(0, 40) + '...';
        }
      }
    }
    // the select must be able to show the community the draft will be published to
    if (selectedCommunityAddress && !communities[selectedCommunityAddress]) {
      communities[selectedCommunityAddress] = { address: selectedCommunityAddress, displayAddress: selectedCommunityAddress };
    }
    return Object.values(communities);
  }, [subscriptions, defaultCommunities, communityAddressParam, selectedCommunityAddress]);
};
