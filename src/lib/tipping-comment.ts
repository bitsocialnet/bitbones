import { validateComment } from '@bitsocial/bitsocial-react-hooks';
import type { Comment } from '@bitsocial/bitsocial-react-hooks';
import { getSharedTransactionClaims, getSignedRecordMismatch, setCommentValidator } from './tipping';

// Registers the check of a carrying comment's own signature, which src/lib/tipping.ts runs before it
// trusts anything a tip reads off a comment. Import this module wherever tipping reads a comment.
// validateComment hashes raw.comment against the cid and verifies the author's and the community's
// signatures offline. With the loaded community, the update must be signed by its current signer, which
// covers delegated and rotated keys and legacy comments. It also needs the commentUpdate, so a comment
// whose update has not arrived is unproven.
setCommentValidator(async (party, community) => {
  // a loaded comment always has a cid, and the hooks read it into a Comment
  const comment = party as unknown as Comment;
  const validation = await validateComment(comment, { validateReplies: false, community });
  if (!validation.valid) {
    return validation.reason;
  }
  // everything tipping reads off the comment must be what was signed, not what a wrapper says
  return getSignedRecordMismatch(comment);
});

// The reply as its author signed it, with the tip from its live update when one has arrived. The
// wallets and the key are read from the signed comment, and only the tip from the update, together
// with the update's signed record, which is what the tip is checked against.
export const withLatestTip = (comment: Comment | undefined, updatedComment: Comment | undefined): Comment | undefined =>
  comment && updatedComment?.tip !== undefined ? { ...comment, tip: updatedComment.tip, raw: updatedComment.raw ?? comment.raw } : comment;

// whether a comment carries the two signed records a tip is checked against
const hasSignedRecords = (comment: Comment): boolean => Boolean(comment.raw?.comment && comment.raw?.commentUpdate);

// The reply with its signed records, where it came without them. A thread shows the account's own reply
// from the account's copy of it, which has the tip but not the community's signed update, so the tip could
// not be checked and the tipper would not see their own tip after a reload. The pages of the tipped comment
// hold the same reply as the community signed it. `parent` is the tipped comment as the comments store has it.
// The reply is returned as it is when it has its records, or when the pages do not hold it.
export const withSignedRecords = (reply: Comment | undefined, parent: Comment | undefined): Comment | undefined => {
  if (!reply || hasSignedRecords(reply)) {
    return reply;
  }
  const pages = Object.values((parent?.replies?.pages ?? {}) as Record<string, { comments?: (Comment | undefined)[] } | undefined>);
  for (const page of pages) {
    const signed = page?.comments?.find((comment) => comment !== undefined && comment.cid === reply.cid && hasSignedRecords(comment));
    if (signed) {
      return signed;
    }
  }
  return reply;
};

// For each reply, by cid, the other replies to the same comment whose tip names one of its transactions.
// `updatedReplies` are the live versions, by the same index.
export const getTipRivals = (replies: (Comment | undefined)[] | undefined, updatedReplies?: (Comment | undefined)[]): Map<string, Comment[]> =>
  getSharedTransactionClaims(replies?.map((reply, index) => withLatestTip(reply, updatedReplies?.[index])));
