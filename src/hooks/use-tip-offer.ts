import { useAccount, useAccountComments, useComment } from '@bitsocial/bitsocial-react-hooks';
import type { Comment, Community } from '@bitsocial/bitsocial-react-hooks';
import { getTipOfferBlock } from '../lib/tipping';

// Why no tip is offered on a comment, or undefined when one can be: the conditions of tipping/v1 that
// are read off the thread, the community and the account. A tip is paid before its reply is published, so
// a reply the community would refuse, or would serve under another identity, must stop the tip first.
// Mounted only for a comment whose tip form is open: it reads the thread's post and the account's own
// comments in the community.
// `updatedComment` is the live version of the comment, where the thread keeps one apart.
const useTipOfferBlock = (comment: Comment | undefined, updatedComment: Comment | undefined, community: Community | undefined): string | undefined => {
  const account = useAccount();
  const isPost = Boolean(comment?.cid) && !comment?.parentCid;
  // the thread is on screen, so its post is cached: a tip form never fetches it
  const threadPost: Comment | undefined = useComment(!isPost && comment?.postCid ? { commentCid: comment.postCid, onlyIfCached: true } : undefined);
  // What the community says of the comment now: removed, deleted and its approval arrive with its update, and
  // a reply removed after the thread loaded must not be tipped. The key is read off the signed comment.
  const live: Comment | undefined = comment && updatedComment?.cid === comment.cid ? { ...comment, ...updatedComment, signature: comment.signature } : comment;
  // removed, locked and archived arrive with the post's update, and without one nothing is known of them:
  // a post tipped before its first update could be locked
  const threadStart = isPost ? live : threadPost;
  const post = threadStart?.updatedAt ? threadStart : undefined;
  // A ban is written into the updates of the banned author's own comments, which is the only place a
  // client reads it from. An author who never commented here has none to read.
  const { accountComments } = useAccountComments(comment?.communityAddress ? { communityAddress: comment.communityAddress } : undefined);
  const banExpiries = accountComments.flatMap((accountComment) => {
    const banExpiresAt: unknown = accountComment?.author?.community?.banExpiresAt;
    return typeof banExpiresAt === 'number' ? [banExpiresAt] : [];
  });
  return getTipOfferBlock({
    comment: live,
    post,
    community,
    authorAddress: account?.author?.address,
    signerPublicKey: account?.signer?.publicKey,
    banExpiresAt: banExpiries.length ? Math.max(...banExpiries) : undefined,
  });
};

export default useTipOfferBlock;
