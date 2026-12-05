const commentCidPattern = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58})$/;

export const isLegacyCommunityName = (address: string | undefined): boolean => Boolean(address && /\.eth$/i.test(address));

export const getLegacyCommunityArchiveUrl = (address: string | undefined, cid: string | undefined, recordedAddress?: string): string | undefined => {
  if (recordedAddress && address?.toLowerCase() !== recordedAddress.toLowerCase()) {
    return undefined;
  }
  if (isLegacyCommunityName(address) && cid && commentCidPattern.test(cid)) {
    return `https://5archive.org/c/${cid}`;
  }
};
