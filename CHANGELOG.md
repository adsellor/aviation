# Changelog

All packages in this monorepo release in lockstep with one version number, so
there is one changelog for all of them. Per-package `CHANGELOG.md` files were
removed: conventional-commit tooling could not scope entries to a package and
produced five identical logs describing mostly-core changes.


# 0.5.1 (2026-08-21)


### Bug Fixes

* exclude native build output from published tarballs ([94c07a5](codeberg.org/adsellor/aviation/commits/94c07a53ab7b15bf9b0b630ce0c1e42bb1b2d1b1))
* deflake seek test and clear cast lint violations ([9eb9c3f](codeberg.org/adsellor/aviation/commits/9eb9c3fff289b54b9ade86c7278be59762d2de73))


### Features

* interruption js surface with hook docs and diagnostics ([1a6ffc5](codeberg.org/adsellor/aviation/commits/1a6ffc593b76be8c6779ba344f806da798057d2c))
* interruption policy modes with lossless domain event ([411ab4d](codeberg.org/adsellor/aviation/commits/411ab4d1fea500e0bb5cd9ce7e39a478f65502d9))
* stream all domain events losslessly to js and plugins ([708dc04](codeberg.org/adsellor/aviation/commits/708dc0424d4c344f60eb866c5b317b4555cc81f6))
* structured audio routes and configurable unplug behavior ([5f0afa9](codeberg.org/adsellor/aviation/commits/5f0afa9f7fbc1537551ab8b081928a866a9b9efb))
* wire interruption sensors into the coordinator headlessly ([df9fba4](codeberg.org/adsellor/aviation/commits/df9fba4d3b5742a0f8be95ddf498ca7c2611a7e3))

# 0.5.0 (2026-08-21)


### Features

* plugin error isolation, lossless events, engine sidecars, opt-in cache ([40bcd87](codeberg.org/adsellor/aviation/commits/40bcd878a44131ed494620c3cd7cbb12afbf8c84))

# 0.4.0 (2026-07-12)


### Bug Fixes

* pip attachment, KVO observability ([fc25e59](codeberg.org/adsellor/aviation/commits/fc25e59be556d0bdb9ed664f0ca89a2314610072))


### Features

* 0.2 ([0e529f8](codeberg.org/adsellor/aviation/commits/0e529f87190622fbebfeae8fc45384c7b087d334))
* 0.3 — audio/video packages, plugin system, IMA cleanup, release config ([9e963ef](codeberg.org/adsellor/aviation/commits/9e963ef4eb686e18c2d35a899d8c421968349f88))
* add fullscreen, AirPlay, and Chromecast casting support ([7127d62](codeberg.org/adsellor/aviation/commits/7127d62f17a2857a846345f803e8bfc41665d672))
* add load method and async ad request support ([26ef03c](codeberg.org/adsellor/aviation/commits/26ef03c105d907cd546e6a1e7e1078ae81289f61))
* harden correctness, native skipToIndex(autoPlay), dedup, perf ([26018a9](codeberg.org/adsellor/aviation/commits/26018a950b720c4e0a84190563dfbd952a1016c4))

# 0.3.0 (2026-05-14)


### Bug Fixes

* pip attachment, KVO observability ([fc25e59](codeberg.org/adsellor/aviation/commits/fc25e59be556d0bdb9ed664f0ca89a2314610072))


### Features

* 0.2 ([0e529f8](codeberg.org/adsellor/aviation/commits/0e529f87190622fbebfeae8fc45384c7b087d334))
* add fullscreen, AirPlay, and Chromecast casting support ([7127d62](codeberg.org/adsellor/aviation/commits/7127d62f17a2857a846345f803e8bfc41665d672))
* add load method and async ad request support ([26ef03c](codeberg.org/adsellor/aviation/commits/26ef03c105d907cd546e6a1e7e1078ae81289f61))
