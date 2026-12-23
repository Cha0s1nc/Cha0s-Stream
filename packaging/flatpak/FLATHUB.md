# Flatpak and Flathub

Flathub builds open-source apps from source with no network. So the manifest
builds Stream from a git commit of this repo, with every npm package and the
Electron zip pinned as sources:

- `flatpak-template.yml`: the manifest, edited by hand (permissions, runtime,
  build commands). Its app source says `@COMMIT@`.
- `update-sources.sh <tag or sha>`: fills in that commit and runs
  [flatpak-node-generator](https://github.com/flatpak/flatpak-builder-tools/tree/master/node)
  on that commit's `package-lock.json`. Writes `xyz.chaosinc.stream.yml` and
  `generated-sources.json` here, which is what Flathub builds. Both are
  gitignored: they belong to one commit, and their home is the Flathub repo.
- `build-local.sh [bundle]`: builds that manifest the way Flathub does
  (`--sandbox`, offline) and installs it. With an argument it also writes a
  single-file bundle.
- `flathub.json`: x86_64 only, matching the other Linux builds.

CI (`build-flatpak` in `.github/workflows/build.yml`) runs both scripts on every
build, so a manifest that Flathub would fail to build shows up as a warning on
the run, and each release carries a `.flatpak` bundle.

The Flatpak does not update itself: Flathub delivers its updates, and the
in-app updater stands down when `FLATPAK_ID` is set. OS media mode uses the
bundled playerctl over MPRIS instead of xdotool.

## Before submitting

1. **Screenshots.** Add a `<screenshots>` block to
   `xyz.chaosinc.stream.metainfo.xml`, default first, hosted at a stable URL
   (chaosinc.xyz or a tagged raw GitHub file). Flathub rejects listings
   without them.
2. **Release line.** Add `<release version="X.Y.Z" date="..."/>` to the
   metainfo, newest first, before each tag Flathub should get.
3. **Icon.** Flathub shows the icon on flathub.org. The app icon is still the
   pre-redesign one (`assets/icon.png`), and its artist's terms aren't written
   down here. Settle both first.
4. **Permissions.** `--talk-name=org.mpris.MediaPlayer2.*` is there for OS
   media mode. Flathub reviewers may ask about it; that is the answer.
   Custom commands that run shell scripts run inside the sandbox, so they
   can't start programs on the host.
5. **Generate and build for the tag.** On Linux, once the tag is pushed:

   ```sh
   packaging/flatpak/update-sources.sh v2.5.0
   flatpak install --user -y flathub org.flatpak.Builder
   packaging/flatpak/build-local.sh
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder manifest packaging/flatpak/xyz.chaosinc.stream.yml
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder repo ~/.cache/cha0s-stream-flatpak/repo
   ```

   The repo check complains about screenshots not mirrored into the repo;
   Flathub's own build does that, so ignore it locally.

## Submitting

1. Fork https://github.com/flathub/flathub, branch from `new-pr`, add
   `xyz.chaosinc.stream.yml`, `generated-sources.json` and `flathub.json` at the
   top level, and open the PR against `new-pr`.
2. Once accepted, Flathub makes `flathub/xyz.chaosinc.stream` and gives you
   write access.
3. **Verify the app id.** Log in at flathub.org with GitHub, open the app's
   developer page and take the verification token. Serve it at
   `https://chaosinc.xyz/.well-known/org.flathub.VerifiedApps.txt` (the same
   file Cascade's token goes in, one token per line).

## Each release

Flathub's bot watches this repo's `vX.Y.Z` tags and opens a PR moving the app
source to the new commit. If `package-lock.json` changed, that PR fails its
offline build on the missing packages: run `update-sources.sh vX.Y.Z`, copy
both files into the Flathub repo in a PR of your own, and close the bot's.
