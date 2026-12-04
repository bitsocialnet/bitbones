// injected by vite.config.js — importing package.json here would inline the whole manifest
const commitRef = import.meta.env.VITE_COMMIT_REF?.slice(0, 7);

// master deploys share the release's package version, so show the commit beside it
const appVersionLabel = `v${import.meta.env.VITE_APP_VERSION}${commitRef ? ` ${commitRef}` : ''}`;

export default appVersionLabel;
