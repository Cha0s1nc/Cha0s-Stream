# Flatpak and Flathub

## What's here: a CI test build, not the Flathub manifest

Flathub's requirements (https://docs.flathub.org/docs/for-app-authors/requirements,
"Generative AI policy") say Flathub manifests must not contain AI-generated or
AI-assisted content, and that disclosure doesn't exempt them. Everything in this
folder was written by Claude, so none of it is the manifest to submit. The
manifest that goes to Flathub has to be written by hand, without basing it on
these files.

What this folder does instead is build Crosscurrent the way Flathub would (from a git
commit, offline, every npm package pinned), so CI catches packaging problems and
each release carries a `.flatpak` bundle people can install before Crosscurrent is on
Flathub. A bundle gets no updates.

- `flatpak-template.yml`: the test-build manifest. Its app source says `@COMMIT@`.
- `update-sources.sh <tag or sha>`: fills in that commit and runs
  flatpak-node-generator on that commit's `package-lock.json`. Writes
  `test-build.yml` and `generated-sources.json` here (gitignored).
- `build-local.sh [bundle]`: builds `test-build.yml` offline (`--sandbox`) and
  installs it; with an argument it also writes a single-file bundle.
- `dev.fallwater.crosscurrent.desktop`, `dev.fallwater.crosscurrent.metainfo.xml`: the desktop
  entry and the listing the test build installs. Also Claude-written.
- `flathub.json`: x86_64 only.

CI's `build-flatpak` job (in `.github/workflows/build.yml`) runs both scripts on
every build. A failure there is a warning and doesn't hold back the other
installers.

The app side is ready for any Flatpak: the in-app updater stands down when
`FLATPAK_ID` is set (Flathub delivers updates and apps there must not update
themselves), and OS media mode uses playerctl over MPRIS instead of xdotool,
so the Flathub manifest needs playerctl as a module and
`--talk-name=org.mpris.MediaPlayer2.*` for that mode to work.

## Flathub's other AI rules that apply

From the same policy:

- Any AI-generated code, documentation or packaging in the app or its Flathub
  packaging has to be disclosed, with which parts and roughly how much.
  Reviewers decide case by case and may reject on the extent of it. That
  includes this repo's code, the metainfo and the desktop file.
- AI tools or agents must not open or automate the submission PR, or write its
  commit messages, description, review comments or replies.
- Using AI only for research, discussion or debugging needs no disclosure when
  no generated material ends up in the app or its packaging.

## Also needed before submitting

- Screenshots in the metainfo, hosted at a stable URL.
- A settled app icon: it's still the pre-redesign one, and its artist's terms
  aren't written down here.
- App id verification: a token at
  `https://fallwater.dev/.well-known/org.flathub.VerifiedApps.txt`.
