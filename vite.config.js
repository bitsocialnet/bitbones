import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Inject only where used, so browser dependencies get Buffer and process without replacing globals.
const inject = { Buffer: ['buffer', 'Buffer'], process: 'process' };

const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const appVersion = packageJson.version;
const isProfilingBuild = process.env.REACT_PERF_PROFILE === '1';
// Read the checked-out commit from git. A source tarball has no .git and shows no commit, even when it
// is extracted inside another repository: --show-prefix prints the path from the repository root to
// this directory, which is empty only when this directory is itself the root.
function readGitCommit() {
  try {
    const [prefix, head] = execFileSync('git', ['rev-parse', '--show-prefix', 'HEAD'], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).split('\n');
    return prefix === '' ? head : '';
  } catch {
    return '';
  }
}
// Vercel sets VERCEL_GIT_COMMIT_SHA and GitHub Actions sets GITHUB_SHA; neither has the VITE_ prefix,
// so the value only reaches the app through the define below. GITHUB_SHA comes after git: on a
// workflow_dispatch release retry it is the dispatching branch's commit, not the checked-out tag.
const commitRef = process.env.VITE_COMMIT_REF || process.env.VERCEL_GIT_COMMIT_SHA || readGitCommit() || process.env.GITHUB_SHA || '';

// Serve and emit /version.json, and expose the version to the app as an env value. Importing
// package.json from src/ instead would inline the WHOLE manifest — every dependency and version —
// into the browser bundle. vercel.json already sends no-cache headers for /version.json.
function appVersionMetadataPlugin() {
  const payload = `${JSON.stringify({ version: appVersion, commitRef: commitRef || undefined })}\n`;
  return {
    name: 'bitbones-version-metadata',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.end(payload);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: payload });
    },
  };
}

// vite 8 bundles with rolldown instead of rollup, and rolldown ignores optimizeDeps.esbuildOptions.
// @vitejs/plugin-react used to emit its automatic-JSX config there, which needed a local shim
// (adaptReactPluginForRolldown, ported from 5chan) to translate into optimizeDeps.rolldownOptions.
// As of @vitejs/plugin-react 6.1.0 the plugin emits rolldownOptions.transform.jsx itself, so the
// shim was a verified no-op and is gone. If plugin-react is ever pinned back below 6.1.0, JSX in
// prebundled deps breaks and the shim has to come back.

// https://vite.dev/config/
export default defineConfig({
  define: {
    global: 'self',
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    'import.meta.env.VITE_COMMIT_REF': JSON.stringify(commitRef),
    // shown in the status bar, the dependencies are pinned to exact versions
    'import.meta.env.VITE_PKC_JS_VERSION': JSON.stringify(packageJson.dependencies['@pkcprotocol/pkc-js']),
    'import.meta.env.VITE_HOOKS_VERSION': JSON.stringify(packageJson.dependencies['@bitsocial/bitsocial-react-hooks']),
  },

  plugins: [
    appVersionMetadataPlugin(),

    // @vitejs/plugin-react 6 returns an array of plugins
    ...react(),

    // set up pwa / service worker
    VitePWA({
      disable: isProfilingBuild,
      registerType: 'autoUpdate',
      manifest: {
        short_name: 'bitbones',
        name: 'bitbones',
        icons: [
          {
            src: 'manifest-icon-192x192.png',
            type: 'image/png',
            sizes: '192x192',
          },
          {
            src: 'manifest-icon-512x512.png',
            type: 'image/png',
            sizes: '512x512',
          },
        ],
        start_url: '.',
        display: 'standalone',
        theme_color: '#000000',
        background_color: '#aaaaaa',
      },
      workbox: {
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10mb
        runtimeCaching: [
          // cache the entire react app
          {
            urlPattern: ({ url }) => url.origin === self.location.origin,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'everything-react-app-cache',
              expiration: {
                maxEntries: 500,
                // never expire the cache in case server goes down
                maxAgeSeconds: undefined,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],

  // electron uses file:// urls, so need base ./
  base: './',

  optimizeDeps: { rolldownOptions: { transform: { inject } } },
  resolve: {
    // Only the Node built-ins used in the browser. Leave crypto to the browser builds of dependencies.
    alias: {
      ...(isProfilingBuild ? { 'react-dom/client': 'react-dom/profiling' } : {}),
      assert: 'assert',
      buffer: 'buffer',
      events: 'events',
      process: 'process',
      stream: 'stream-browserify',
      'node:stream': 'stream-browserify',
      util: 'util/',
    },
  },

  build: {
    rolldownOptions: { transform: { inject } },
    // usually vite uses 'dist', but we want to use 'dist' for electron
    outDir: isProfilingBuild ? 'build-profile' : 'build',

    // don't include sourcemap in the electron app or ipfs build
    sourcemap: isProfilingBuild || process.env.GENERATE_SOURCEMAP === 'true' ? true : undefined,
    ...(isProfilingBuild ? { minify: false } : {}),

    // try to support as old browsers as possible
    target: ['chrome67', 'edge79', 'firefox68', 'opera54', 'safari14'],
  },
});
