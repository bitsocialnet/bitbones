import { useAccount, useAccountComments, useComment } from '@bitsocial/bitsocial-react-hooks';
import type { Comment, Community } from '@bitsocial/bitsocial-react-hooks';
import { getTipOfferBlock } from '../lib/tipping';

// Why no tip is offered on a comment, or undefined when one can be: the conditions of tipping/v1 that
// are read off the thread, the community and the account. A tip is paid before its reply is published, so
// a reply the community would refuse, or would serve under another identity, must stop the tip first.
// Mounted only for a comment whose tip form is open: it reads the thread's post and the account's own
// comments in the community.
const useTipOfferBlock = (comment: Comment | undefined, community: Community | undefined): string | undefined => {
  const account = useAccount();
  const isPost = Boolean(comment?.cid) && !comment?.parentCid;
  // the thread is on screen, so its post is cached: a tip form never fetches it
  const threadPost: Comment | undefined = useComment(!isPost && comment?.postCid ? { commentCid: comment.postCid, onlyIfCached: true } : undefined);
  // removed, locked and archived arrive with the post's update, and without one nothing is known of them
  const post = isPost ? comment : threadPost?.updatedAt ? threadPost : undefined;
  // A ban is written into the updates of the banned author's own comments, which is the only place a
  // client reads it from. An author who never commented here has none to read.
  const { accountComments } = useAccountComments(comment?.communityAddress ? { communityAddress: comment.communityAddress } : undefined);
  const banExpiries = accountComments.flatMap((accountComment) => {
    const banExpiresAt: unknown = accountComment?.author?.community?.banExpiresAt;
    return typeof banExpiresAt === 'number' ? [banExpiresAt] : [];
  });
  return getTipOfferBlock({
    comment,
    post,
    community,
    authorAddress: account?.author?.address,
    signerPublicKey: account?.signer?.publicKey,
    banExpiresAt: banExpiries.length ? Math.max(...banExpiries) : undefined,
  });
};

export default useTipOfferBlock;
