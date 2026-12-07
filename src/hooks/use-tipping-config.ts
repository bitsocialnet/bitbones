import { useCommunity } from '@bitsocial/bitsocial-react-hooks';
import { useMemo } from 'react';
import { getTippingConfig } from '../lib/tipping';
import type { Community } from '@bitsocial/bitsocial-react-hooks';
import type { TippingConfig } from '../lib/tipping';
import { useCommunityIdentifier } from './use-community-identifier';

// The community of a tip record, once its own record has loaded, or undefined. A comment's update is
// validated against the community's signature, so a tip is not checked before it is here. A tip record
// is displayed whether or not the community still publishes tipping/v1 options: those say what it
// accepts now, and it can still serve records it wrote before.
export const useTipCommunity = (communityAddress: string | undefined): Community | undefined => {
  const communityIdentifier = useCommunityIdentifier(communityAddress);
  const community: Community | undefined = useCommunity(communityIdentifier ? { community: communityIdentifier } : undefined);
  return community?.updatedAt ? community : undefined;
};

// whether the community's record could not be loaded at all, so a tip of it can't be checked
export const useTipCommunityFailed = (communityAddress: string | undefined): boolean => {
  const communityIdentifier = useCommunityIdentifier(communityAddress);
  const community: Community | undefined = useCommunity(communityIdentifier ? { community: communityIdentifier } : undefined);
  return community?.state === 'failed' && !community.updatedAt;
};

// the tipping/v1 options a community publishes, or undefined when it accepts no tips
const useTippingConfig = (communityAddress: string | undefined): TippingConfig | undefined => {
  const communityIdentifier = useCommunityIdentifier(communityAddress);
  const community = useCommunity(communityIdentifier ? { community: communityIdentifier } : undefined);
  const challenges: unknown = community?.challenges;
  // the community rides along: a comment's update is validated against its signature
  return useMemo(() => {
    const config = getTippingConfig({ challenges });
    return config && { ...config, community };
  }, [challenges, community]);
};

export default useTippingConfig;
