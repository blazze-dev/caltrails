# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead: open the [Security tab](https://github.com/jsabutis/caltrails/security) of this repository and choose "Report a vulnerability". Only the maintainer can see what you send.

Include what you found, the steps to reproduce it, and the version or commit you tested. If you have a proof of concept, attach it.

You can expect a first reply within 7 days. After that the maintainer will keep you updated on the fix and agree a disclosure date with you. Reports are credited in the release notes unless you ask to stay anonymous.

## What is in scope

1. **The recap Worker** in `worker/` and the recap page in `recap/`: upload authorization, storage paths, anything that lets one person read, overwrite or delete another person's recap.
2. **The Android app** and its recorder plugin: anything that exposes your location history, your hike data or your share secret to another app or person.
3. **The pipeline**: anything that makes a build run untrusted code or write outside `pipeline/out` and `pipeline/.cache`.

## What is out of scope

1. Findings that need a rooted phone or physical access to an unlocked phone.
2. Missing hardening headers on the local dev server.
3. Problems in OpenStreetMap, Protomaps, Mapterhorn or other upstream data. Report those to their owners.

## Supported versions

CalTrails is pre-1.0. Fixes land on `main` and in the latest release only.

## Your own deployment

If you run the recap Worker yourself, keep `SHARE_SECRET` in `wrangler secret put` and never in a file. If you think the secret leaked, rotate it and clear the old recaps from your R2 bucket.
