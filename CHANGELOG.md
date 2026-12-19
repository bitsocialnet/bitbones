## [0.4.1](https://github.com/bitsocialnet/bitbones/compare/v0.4.0...v0.4.1) (2026-12-19)


### Bug Fixes

* **deps:** upgrade hooks and pkc-js for local RPC safety ([#75](https://github.com/bitsocialnet/bitbones/issues/75)) ([9418961](https://github.com/bitsocialnet/bitbones/commit/941896122bf140d3043484b054b037b35be921ba))
* **electron:** replace third-party HTTP routers in the defaults ([#74](https://github.com/bitsocialnet/bitbones/issues/74)) ([035b10f](https://github.com/bitsocialnet/bitbones/commit/035b10f1e271596c48f76027a3fe31b0b2b4ec7c)), closes [pkcprotocol/pkc-js#729](https://github.com/pkcprotocol/pkc-js/issues/729)
* **tips:** preserve the sending wallet across the hooks 0.8.0 upgrade ([#73](https://github.com/bitsocialnet/bitbones/issues/73)) ([5935df7](https://github.com/bitsocialnet/bitbones/commit/5935df791a2bef6dec65deb5cb99fc28706c33b7))



# [0.4.0](https://github.com/bitsocialnet/bitbones/compare/v0.3.0...v0.4.0) (2026-12-07)


### Tipping changes to know

* Tips follow BSIP-24, so communities running the current tipping challenge with fees accept them. The confirm dialog lists each fee with its recipient, and a tip is shown as verified only when its fees check out too. Tip replies in the earlier format, with a single `fee`, are no longer shown. A tip saved as pending by 0.3.0 is converted when it is read ([#61](https://github.com/bitsocialnet/bitbones/pull/61)).
* An ERC-20 or ERC-721 tip and its ERC-20 fees go out as one transaction. The first such tip makes the in-app wallet an EIP-7702 delegated account (Simple7702Account), and it stays one. Where batching is not available, the tip and its fees are sent separately ([#63](https://github.com/bitsocialnet/bitbones/pull/63)).
* An owned community's settings load after a reload again, by name or by public key, so the 0.3.0 advice to open them by public key no longer applies ([#58](https://github.com/bitsocialnet/bitbones/issues/58)).


### Bug Fixes

* **community settings:** show an owned community's settings after a reload ([#68](https://github.com/bitsocialnet/bitbones/issues/68)) ([dd59429](https://github.com/bitsocialnet/bitbones/commit/dd594298fd30a743cc07f83ae7d85b5dea3e8385)), closes [#58](https://github.com/bitsocialnet/bitbones/issues/58) [#56](https://github.com/bitsocialnet/bitbones/issues/56)
* **submit:** open the submit form before the account has loaded ([#64](https://github.com/bitsocialnet/bitbones/issues/64)) ([c8c4096](https://github.com/bitsocialnet/bitbones/commit/c8c40967fd7ffa0addd0b65d6631ab635bde3831))
* **tipping:** close the account-edit races and the smaller gaps left from the tipping review ([#62](https://github.com/bitsocialnet/bitbones/issues/62)) ([f1fe5d5](https://github.com/bitsocialnet/bitbones/commit/f1fe5d5c2fed9db2a1aefa5099340c1c5ed82eb2))
* **tipping:** close the rest of the gaps from the tipping review ([#65](https://github.com/bitsocialnet/bitbones/issues/65)) ([edb54b2](https://github.com/bitsocialnet/bitbones/commit/edb54b26f45d1be7d8dd3c10671cbd12e988fbe8)), closes [#42](https://github.com/bitsocialnet/bitbones/issues/42)
* **tipping:** follow BSIP-24 for the token list, the claim, fees and verification ([#61](https://github.com/bitsocialnet/bitbones/issues/61)) ([b9e895c](https://github.com/bitsocialnet/bitbones/commit/b9e895c1f87cebc3c84bec4ce6ec0d3b516461d2)), closes [#60](https://github.com/bitsocialnet/bitbones/issues/60)
* **tipping:** show the tipper their own tip after a reload ([#66](https://github.com/bitsocialnet/bitbones/issues/66)) ([b5f0ab8](https://github.com/bitsocialnet/bitbones/commit/b5f0ab821d92e5eaca150c50401ff0293ce71006))


### Features

* **tipping:** send a token tip and its token fees as one transaction ([#63](https://github.com/bitsocialnet/bitbones/issues/63)) ([8d2e53b](https://github.com/bitsocialnet/bitbones/commit/8d2e53b530d3f51c1c8654f1147c875939544d6d)), closes [#29](https://github.com/bitsocialnet/bitbones/issues/29)



# [0.3.0](https://github.com/bitsocialnet/bitbones/compare/v0.2.0...v0.3.0) (2026-12-05)


### Community names and older links

* bitbones now uses the current Bitsocial name registry. Open public communities using their `.bso` name or public key. Older `.eth` post and reply links offer a direct link to the same post or reply on 5archive when available ([#57](https://github.com/bitsocialnet/bitbones/pull/57)).
* If a local `.eth` community's settings open blank after a reload, open its settings using the community's public key ([#58](https://github.com/bitsocialnet/bitbones/issues/58)).


### Bug Fixes

* **comment line:** label a failed account comment as failed, not pending ([#44](https://github.com/bitsocialnet/bitbones/issues/44)) ([35639c3](https://github.com/bitsocialnet/bitbones/commit/35639c39b7f4011fc5915af17258cb375aa03877))
* **errors:** list publish and edit errors with a copyable full error ([#50](https://github.com/bitsocialnet/bitbones/issues/50)) ([375b55f](https://github.com/bitsocialnet/bitbones/commit/375b55f0263b8b842cb950d8a140032902449f82)), closes [#39](https://github.com/bitsocialnet/bitbones/issues/39)
* **load errors:** upgrade to bitsocial-react-hooks 0.3.1 and show failed loads ([#41](https://github.com/bitsocialnet/bitbones/issues/41)) ([5a018a6](https://github.com/bitsocialnet/bitbones/commit/5a018a66570fb2bc4e898f596bcb538b903effc5))
* **menu:** show the build's commit hash beside the version ([#53](https://github.com/bitsocialnet/bitbones/issues/53)) ([e737103](https://github.com/bitsocialnet/bitbones/commit/e737103e0aaf5a76a57c1c9988efe2c4f1772d50))
* **submit:** allow a title-only post ([#38](https://github.com/bitsocialnet/bitbones/issues/38)) ([22d79aa](https://github.com/bitsocialnet/bitbones/commit/22d79aa92fa7f6f954187228b5bf9907b2a88a47)), closes [#37](https://github.com/bitsocialnet/bitbones/issues/37)
* **tipping:** validate the comment that carries a wallet proof ([#46](https://github.com/bitsocialnet/bitbones/issues/46)) ([35dd06f](https://github.com/bitsocialnet/bitbones/commit/35dd06fb7fab39451d0300106d43ece8367bd4e7))
* **wallet proofs:** verify BSIP-22 proofs with the bitsocial-react-hooks validator ([#51](https://github.com/bitsocialnet/bitbones/issues/51)) ([61217e0](https://github.com/bitsocialnet/bitbones/commit/61217e01a014e09ece3af7388ff284622ad84482)), closes [#35](https://github.com/bitsocialnet/bitbones/issues/35)


### Features

* **analytics:** count bitbones.app visits with Vercel Web Analytics ([#45](https://github.com/bitsocialnet/bitbones/issues/45)) ([b80ab4c](https://github.com/bitsocialnet/bitbones/commit/b80ab4c0038e8628c5f939062d7b9c40b3cd565b))
* **inbox:** show a verified tip as a tip notification ([#49](https://github.com/bitsocialnet/bitbones/issues/49)) ([36ab076](https://github.com/bitsocialnet/bitbones/commit/36ab0764c051754be4dc26af9494482adc2bd7b0))
* **tipping:** tip comment authors from the in-app wallet under tipping/v1 ([#28](https://github.com/bitsocialnet/bitbones/issues/28)) ([57f78dc](https://github.com/bitsocialnet/bitbones/commit/57f78dca340db7d7b149fad769b444978436bf46))



# [0.2.0](https://github.com/bitsocialnet/bitbones/compare/v0.1.0...v0.2.0) (2026-11-20)


### Bug Fixes

* **challenge modal:** read keyed challenges and answer by challenge index ([#34](https://github.com/bitsocialnet/bitbones/issues/34)) ([d6f124a](https://github.com/bitsocialnet/bitbones/commit/d6f124ac7c7d7db6b5e9f1c90ebc434938253771))
* **deploy:** serve the verified signed release in production ([10ee993](https://github.com/bitsocialnet/bitbones/commit/10ee9932f644a795a38d39777d119549971c8bd5))
* **release:** expose Windows native rebuild progress ([71ff9d9](https://github.com/bitsocialnet/bitbones/commit/71ff9d99f4780c330ba413417661b1e9774b7893))
* **release:** prevent Windows native rebuild from hanging ([25783b5](https://github.com/bitsocialnet/bitbones/commit/25783b5fc6401c280d945f2cca60120b14b05a13))
* **release:** publish existing tags without a historical target ([cf0335b](https://github.com/bitsocialnet/bitbones/commit/cf0335bae7899eb580c46b28bbbc1ec15e74fdbe))
* **release:** retry pinned tags on a supported macOS runner ([9181091](https://github.com/bitsocialnet/bitbones/commit/91810914675ac6a52ac66073cf0f1975a02d69a1))


### Performance Improvements

* **ci:** cache packages and parallelize verification ([50c5e02](https://github.com/bitsocialnet/bitbones/commit/50c5e0225c0e0a1fdd578370f56a75cf0b54a717))


### BREAKING CHANGES

* **challenge modal:** challenge answers now use the keyed format that upgraded Bitsocial nodes require. Communities whose nodes have not upgraded reject challenge answers from this version until their operators upgrade.



# 0.1.0 (2026-11-16)


### Bug Fixes

* **about:** render the about logo pixelated ([7697866](https://github.com/bitsocialnet/bitbones/commit/7697866e094f4f82cea8bf4e356c05d7794b9470))
* **agents:** reject retired Cursor skill links ([4ae657e](https://github.com/bitsocialnet/bitbones/commit/4ae657e9888632dd2a4d0dd105df024535e7602a))
* **agents:** use native paths in workflow tests ([add1f60](https://github.com/bitsocialnet/bitbones/commit/add1f60fb75709aa0d0a9868e399bcfdd3f57e0f))
* **ai-tools:** redact overlapping Jev credentials completely ([#7](https://github.com/bitsocialnet/bitbones/issues/7)) ([64c9dfa](https://github.com/bitsocialnet/bitbones/commit/64c9dfa01f5e4d1ac07f4ee906f9d3fa1353947f))
* **deps:** clear the 25 fixable dependabot alerts ([cd2fabb](https://github.com/bitsocialnet/bitbones/commit/cd2fabb7553e99f3204f55c349592fbdd310bdde))
* **deps:** patch vulnerable transitive packages [skip github-alerts] [skip ci] ([3f05f0f](https://github.com/bitsocialnet/bitbones/commit/3f05f0f05345371037514bef71f171959e312c59))
* **deps:** upgrade electron to 44 and capacitor to 7.6.9 [skip ci] [skip github-alerts] ([05a796e](https://github.com/bitsocialnet/bitbones/commit/05a796ea49321c444b21d5b1924b9ca527f86193))
* **dev scripts:** keep the browser slot, dev servers and list mirror consistent ([#19](https://github.com/bitsocialnet/bitbones/issues/19)) ([7c2866d](https://github.com/bitsocialnet/bitbones/commit/7c2866d28e64180994d4faf8d832f52a02eff0c5))
* **dev scripts:** reclaim a killed runner's browser slot and keep electron:dev and hangups on this checkout's server ([adcb5a0](https://github.com/bitsocialnet/bitbones/commit/adcb5a0c5673fd074be851c4007dbf13d95316dc)), closes [#18](https://github.com/bitsocialnet/bitbones/issues/18)
* **electron:** download kubo from GitHub releases, drop the kubo npm package ([#9](https://github.com/bitsocialnet/bitbones/issues/9)) ([f357e9b](https://github.com/bitsocialnet/bitbones/commit/f357e9beb03af03cf5e01528fddd3846e181b537))
* **electron:** repair IPFS daemon, relaunch and menu bar lifecycle bugs ([#21](https://github.com/bitsocialnet/bitbones/issues/21)) ([1aa9046](https://github.com/bitsocialnet/bitbones/commit/1aa9046ca8861032988b1b78b3595007b7b53e64))
* **electron:** send a referrer for youtube embeds in the packaged app ([bddc710](https://github.com/bitsocialnet/bitbones/commit/bddc71015d30ed257644f807d2ee957b4a440a93))
* **embed:** send the origin as referrer so youtube embeds play ([713aa64](https://github.com/bitsocialnet/bitbones/commit/713aa64f746c34de29f9989dd60524a9b6e94143))
* **feed:** pass useFeed a CommentsFilter object in the catalog views ([#3](https://github.com/bitsocialnet/bitbones/issues/3)) ([dd59c91](https://github.com/bitsocialnet/bitbones/commit/dd59c91c57069b79098eb1bc8449b67f96513b0d))
* **i18n:** hyphenate "bare-bones" in the english about text ([75164a8](https://github.com/bitsocialnet/bitbones/commit/75164a80d21d94adc44feddad799eb1c18fc4ec8))
* **jev:** release the browser slot on termination and avoid partial helper results ([#23](https://github.com/bitsocialnet/bitbones/issues/23)) ([c79e409](https://github.com/bitsocialnet/bitbones/commit/c79e409f1d72abfab74d2aaf8c566db15dd37882))
* **publishing:** stop time filter and challenge crashes, duplicate publishes and stale drafts ([#13](https://github.com/bitsocialnet/bitbones/issues/13)) ([95c262c](https://github.com/bitsocialnet/bitbones/commit/95c262c08f02fccb763726234af502c8adca5d13))
* **state-string:** guard the fallback branch against a missing target ([b81e652](https://github.com/bitsocialnet/bitbones/commit/b81e65203cea959e975ff530844fa6c38ba047b5))
* three defects the hooks migration introduced ([aa7d842](https://github.com/bitsocialnet/bitbones/commit/aa7d842288d4c9ebc0e12d5f62db0af7920e9026))
* **utils:** stop getFormattedTime returning undefined into a dereference ([#2](https://github.com/bitsocialnet/bitbones/issues/2)) ([82d0986](https://github.com/bitsocialnet/bitbones/commit/82d0986b718ba6af8474bcf138ae5590159f0099))
* **views:** confirm account deletion and keep settings and publish state accurate ([#16](https://github.com/bitsocialnet/bitbones/issues/16)) ([06eb6e6](https://github.com/bitsocialnet/bitbones/commit/06eb6e652c5c0123640171c376a57f14f403354f))
* **voting:** restore the previous vote when a vote challenge is cancelled ([42a2f90](https://github.com/bitsocialnet/bitbones/commit/42a2f9008737f49c885572c2a1840dfa6330ffa9)), closes [#12](https://github.com/bitsocialnet/bitbones/issues/12)


### Features

* **ai-tools:** add optional Jev browser and translation checks ([#5](https://github.com/bitsocialnet/bitbones/issues/5)) ([685caf8](https://github.com/bitsocialnet/bitbones/commit/685caf8870185327a70c4e77ff2740fd87d03a76))
* **ai-tools:** use shared local Jev credentials ([#6](https://github.com/bitsocialnet/bitbones/issues/6)) ([5bba95d](https://github.com/bitsocialnet/bitbones/commit/5bba95d01810a25e9608c018ae78cfd8e80ee126))
* **devtools:** add automated React render checks ([e6e529f](https://github.com/bitsocialnet/bitbones/commit/e6e529f287b0fb4ea855a6dcb87e3c733b279806))
* **jev:** add blind translation review workflow ([8e7f59a](https://github.com/bitsocialnet/bitbones/commit/8e7f59aa8b45f7a30dbb196708999b1e04f49e2b))
* **jev:** add contrastive translation evaluation ([b8a6140](https://github.com/bitsocialnet/bitbones/commit/b8a6140a62c280d1458ab4c9b9344e3c46bb14be))
* introduce the Bitsocial client as bitbones ([6119138](https://github.com/bitsocialnet/bitbones/commit/6119138d5c5681127838a7033b276ae3de8a569b))
* **release:** ship a release manifest in the HTML archive ([#26](https://github.com/bitsocialnet/bitbones/issues/26)) ([553f9e7](https://github.com/bitsocialnet/bitbones/commit/553f9e7bae2b1681abf3c6491d36a20037cfad39)), closes [#24](https://github.com/bitsocialnet/bitbones/issues/24)
* **release:** sign the release manifest ([41c4109](https://github.com/bitsocialnet/bitbones/commit/41c4109e24529074675c0c93c144eba448993225)), closes [#25](https://github.com/bitsocialnet/bitbones/issues/25)
* **routing:** drop the /p/ prefix from community urls ([b351e20](https://github.com/bitsocialnet/bitbones/commit/b351e20309130e658ce34d2a27756698b66b7c22))
* **routing:** spell out /comment/ and /author/ in urls ([d109021](https://github.com/bitsocialnet/bitbones/commit/d10902128b6d5badca445ac7b91a383f610b1b24))
* **testing:** expand Jev evaluation and browser tooling ([e1aa322](https://github.com/bitsocialnet/bitbones/commit/e1aa322fb2f4691060c9e58a24228af0b813f90f))
* **ui:** redesign bitbones as a developer client ([#27](https://github.com/bitsocialnet/bitbones/issues/27)) ([6515d17](https://github.com/bitsocialnet/bitbones/commit/6515d1767232dd0adcb0a10a06cb1ef4183d3f90))
* **visual-qa:** add optional Decisions screenshot checks ([89fe4ac](https://github.com/bitsocialnet/bitbones/commit/89fe4ac9e79667e29c905875e1eef36baffb7a1e))
* **workflow:** add the playwright browser-automation harness ([2f2b949](https://github.com/bitsocialnet/bitbones/commit/2f2b9498dfe7de87fb30bbf066ec6ff9b95c1aa9))
* **workflow:** port the AI and development workflow from 5chan ([4cda3a7](https://github.com/bitsocialnet/bitbones/commit/4cda3a73f6f4101b94871f0687372ead01d81390))
