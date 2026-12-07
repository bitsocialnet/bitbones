import type { Community } from '@bitsocial/bitsocial-react-hooks';

// The props pkc-js picks into community.editable (its CommunityEditOptionsSchema), in its order, so
// the JSON built here matches the one pkc-js builds once the node sends an update.
const communityEditOptionNames = ['flairs', 'name', 'title', 'description', 'roles', 'rules', 'pubsubTopic', 'features', 'suggested', 'address', 'settings'];

// After a reload bitsocial-react-hooks rebuilds an owned community from its cached record, and pkc-js
// leaves editable undefined on that instance until the node sends an update, which it never does for
// a community that isn't running. Only an owned community carries settings, so a remote community
// keeps an undefined editable and its public props are never sent back as edits.
export const getCommunityEditable = (community: Community | undefined): Record<string, unknown> | undefined => {
  if (community?.editable) {
    return community.editable;
  }
  if (!community?.settings) {
    return undefined;
  }
  const editable: Record<string, unknown> = {};
  for (const propertyName of communityEditOptionNames) {
    if (community[propertyName] !== undefined) {
      editable[propertyName] = community[propertyName];
    }
  }
  return editable;
};
