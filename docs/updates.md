# Updates

FolioDraw updates itself on Windows and Linux.

## What you see

About 15 seconds after it starts, and then once a day, FolioDraw asks GitHub for the newest published release. If that fails, for example because the computer is offline, it asks again after 15 minutes. If it's newer, a message offers **Update and restart**. **Later** hides it until the next start.

| Package | What the button does |
|---|---|
| Windows installer | Downloads the new installer, checks it, closes FolioDraw, installs and starts it again |
| AppImage | Replaces the AppImage file, keeping its name and place |
| tar.gz, installed with `install.sh` | Swaps the program folder. The old version stays until the new one is in place |
| Anything else, or a place FolioDraw can't write to | Opens the download page |

Your vault and settings are kept apart from the program, so updates don't touch them.

## Why it's safe

Every release has `SHA256SUMS` (a fingerprint of each file) and `SHA256SUMS.sig` (its Ed25519 signature). The app has the public half of the release key built in (`src/main/update/key.ts`). It installs nothing unless the signature matches that key and the downloaded file matches its fingerprint.

## For maintainers

- **The private key** is in `~/.config/foliodraw/update-signing-key.pem` on the maintainer's laptop, and in the GitHub secret `UPDATE_SIGNING_KEY`. Never commit it. Keep a backup, in a password manager for example: without it, installed copies can't accept new versions and everyone has to reinstall by hand once.
- **Making a release:** update the version in `package.json` and add a `## <version>` section to `CHANGELOG.md`, merge, then push the tag `v<version>`. GitHub builds a **draft** release. Download its files, try them on Linux and Windows, then publish it. Installed copies only see published releases.
- **Testing updates:** `npm run update:test` builds two versions with a throwaway key, installs the older one, and checks that it updates itself to the newer one.
