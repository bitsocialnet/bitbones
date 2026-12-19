// Prints the GitHub release body to stdout. Run by the finalize-release job in
// .github/workflows/release.yml once every build job has uploaded its artifacts:
//
//   node scripts/release-body > release-body.txt
//
// Assets come from the staged release-assets/ directory (override with RELEASE_ASSETS_DIR). When
// that directory is missing — a local dry run, or re-generating notes for a published release — it
// falls back to the asset list of the matching GitHub release.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync } from 'node:fs';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const { version, dependencies } = JSON.parse(readFileSync(path.join(dirname, '..', 'package.json'), 'utf8'));

// Release preparation generates and reviews CHANGELOG.md. Publish that exact version's
// section so reviewed wording is preserved and notes cannot spill into a previous release.
const changelog = readFileSync(path.join(dirname, '..', 'CHANGELOG.md'), 'utf8');
const releaseChangelog = changelog
  .split(/(?=^#{1,2} \[?\d+\.\d+\.\d+(?:[-+][^\]\s]+)?\]?(?:\s|\(|$))/m)
  .find((section) => section.match(/^#{1,2} \[?([^\]\s]+)\]?(?:\s|\(|$)/)?.[1] === version)
  ?.trim();
if (!releaseChangelog) throw new Error(`CHANGELOG.md has no section for ${version}; run yarn changelog and review it before releasing`);

const assetsDir = path.resolve(dirname, '..', process.env.RELEASE_ASSETS_DIR || 'release-assets');
let files = [];
try {
  files = readdirSync(assetsDir);
} catch {
  files = await getPublishedAssetNames();
}

const linkTo = (file) => `https://github.com/bitsocialnet/bitbones/releases/download/v${version}/${encodeURIComponent(file)}`;
const has = (name, part) => name.toLowerCase().includes(part);
const isHtmlArchive = (name) => name.toLowerCase().endsWith('.zip') && has(name, '-html');

const appImage = files.find((f) => f.endsWith('.AppImage'));
const dmg = files.find((f) => f.endsWith('.dmg'));
const winSetup = files.find((f) => f.toLowerCase().endsWith('.exe') && has(f, 'setup'));
const winPortable = files.find((f) => f.toLowerCase().endsWith('.zip') && has(f, 'win32'));
const apk = files.find((f) => f.endsWith('.apk'));
const htmlZip = files.find(isHtmlArchive);

const section = (title, lines) => {
  const body = lines.filter(Boolean).join('\n');
  return body ? `### ${title}\n${body}` : '';
};

const downloads = [
  dependencies?.['@pkcprotocol/pkc-js'] === '0.0.187' &&
    (dmg || winSetup || winPortable || appImage) &&
    '> **Desktop community hosts** with databases older than version 53 should stop all apps sharing the node and [back up the entire PKC data directory](https://github.com/bitsocialnet/bitbones/blob/master/README.md#download) before installing or launching the update. On Windows, Setup.exe can launch the app automatically. The migration to database version 53 permanently removes some records, including old-format posts and all their replies on databases older than version 52.',
  section('macOS', [dmg && `- [Download DMG](${linkTo(dmg)})`]),
  section('Windows', [
    winSetup && `- Installer: [Download EXE](${linkTo(winSetup)})`,
    winPortable && `- Portable: [Download ZIP](${linkTo(winPortable)})`,
    winSetup &&
      '- If Windows shows "Windows protected your PC" (SmartScreen), click "More info" then "Run anyway". To allow it permanently, right-click the .exe → Properties → check "Unblock".',
  ]),
  section('Linux', [appImage && `- AppImage: [Download](${linkTo(appImage)})`]),
  section('Android', [
    apk && `- APK: [Download](${linkTo(apk)})`,
    apk && has(apk, 'unsigned') && '- This APK is **unsigned** and will not install until it is signed with the release keystore.',
  ]),
  section('Static HTML build', [htmlZip && `- Static HTML archive: [Download](${linkTo(htmlZip)})`]),
]
  .filter(Boolean)
  .join('\n\n');

const introductions = {
  '0.4.1': 'This release keeps desktop RPC credentials out of logs, updates network routing and preserves your tipping wallet during account upgrades.',
  '0.1.0':
    'This release introduces bitbones as a developer client for inspecting Bitsocial feeds, communities, posts, and runtime logs across web, desktop, and Android.',
  '0.2.0':
    'This release answers challenges in the keyed format that upgraded Bitsocial nodes require, so posts, replies, and votes keep working on communities whose nodes have upgraded.',
  '0.3.0': 'This release adds in-app tipping, supports the current Bitsocial name registry, and offers archive links for older posts and replies.',
  '0.4.0':
    "This release brings tipping in line with BSIP-24, sends a token tip and its token fees as one transaction where the wallet and chain support it, and loads an owned community's settings after a reload.",
};
const introduction = introductions[version] ? `${introductions[version]}\n\n` : '';

const releaseBody = `${introduction}Progressive web app:
- https://bitbones.app

CLI client:
- https://github.com/bitsocialnet/bitsocial-cli/releases/latest
${downloads ? `\n## Downloads\n\n${downloads}\n` : ''}
## Changes

${releaseChangelog}`;

console.log(releaseBody);

async function getPublishedAssetNames() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const tag = process.env.GITHUB_REF_NAME || `v${version}`;
  if (!token || !repo) {
    return [];
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'bitbones-release-notes',
        'X-GitHub-Api-Version': '2022-11-28',
        Accept: 'application/vnd.github+json',
      },
    });
    if (!response.ok) {
      return [];
    }
    const data = await response.json();
    return (data.assets || []).map((asset) => asset.name).filter(Boolean);
  } catch {
    return [];
  }
}
