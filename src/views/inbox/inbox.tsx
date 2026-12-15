import { useNotifications, useAccount, type ModerationNotificationType, type Notification } from '@bitsocial/bitsocial-react-hooks';
import { useRef, useEffect } from 'react';
import { Virtuoso } from 'react-virtuoso';
import type { StateSnapshot, VirtuosoHandle } from 'react-virtuoso';
import FeedPost from '../../components/feed-post';
import TipNotification from '../../components/tip-notification';
import { getTip } from '../../lib/tipping';
import { getTipRivals } from '../../lib/tipping-comment';
import styles from './inbox.module.css';

const moderationLabels: Record<ModerationNotificationType, string> = {
  commentApproved: 'approved by moderators',
  commentDisapproved: 'not approved by moderators',
  commentRemoved: 'removed by moderators',
};

let lastVirtuosoState: StateSnapshot | undefined;

function Inbox() {
  const { notifications, markAsRead } = useNotifications();
  const account = useAccount();
  // one payment backs one tip: replies whose verified tips name the same transaction are none of them a tip
  const tipRivals = getTipRivals(notifications.filter(({ type }) => type === 'reply'));
  const unreadNotificationCount = account?.unreadNotificationCount;

  // save last virtuoso state on each scroll
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  useEffect(() => {
    const setLastVirtuosoState = () =>
      virtuosoRef.current?.getState((snapshot) => {
        // TODO: not sure if checking for empty snapshot.ranges works for all scenarios
        if (snapshot?.ranges?.length) {
          lastVirtuosoState = snapshot;
        }
      });
    window.addEventListener('scroll', setLastVirtuosoState);
    // clean listener on unmount
    return () => window.removeEventListener('scroll', setLastVirtuosoState);
  }, []);

  if (account && !notifications.length) {
    return 'empty';
  }

  const renderNotification = (index: number, notification: Notification) => {
    const { type, reason, comment } = notification;
    if (type !== 'reply') {
      const note = moderationLabels[type] + (type !== 'commentApproved' && typeof reason === 'string' && reason ? ' · ' + reason : '');
      if (!comment?.cid || !comment.communityAddress || !comment.author?.address) return <div>{note}</div>;
      return <FeedPost index={index} post={comment} note={note} />;
    }
    // a reply that carries a tip is checked before it reads as one
    const { tip, parentCid } = notification;
    if (getTip({ tip, parentCid })) {
      return <TipNotification index={index} notification={notification} rivals={tipRivals.get(notification.cid)} />;
    }
    return <FeedPost index={index} post={notification} />;
  };

  return (
    <div>
      <button onClick={markAsRead} disabled={!unreadNotificationCount} className={styles.markAsReadButton}>
        mark as read
      </button>
      <Virtuoso
        increaseViewportBy={{ bottom: 1200, top: 600 }}
        totalCount={notifications?.length || 0}
        data={notifications}
        itemContent={(index, notification) => (
          <div className={notification.markedAsRead === false ? styles.unreadNotification : styles.readNotification}>{renderNotification(index, notification)}</div>
        )}
        useWindowScroll={true}
        ref={virtuosoRef}
        restoreStateFrom={lastVirtuosoState}
        initialScrollTop={lastVirtuosoState?.scrollTop}
      />
    </div>
  );
}

export default Inbox;
