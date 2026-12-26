// What a push or a manual run of build.yml does: release, beta, build only, or
// nothing, and at which version. The same rules as Cascade's release-plan.ts,
// minus the platform lists: this repo ships one app.
//
//   node scripts/release-plan.js plan       EVENT, BRANCH, BEFORE, AFTER, LAST_VERSION, TAGS, INPUT_BUMP, INPUT_BETA
//   node scripts/release-plan.js check-pr   BASE, HEAD, TITLE; fails if a pull request carries a release marker
//
// Input comes through environment variables and commit messages are read from
// git here, so nothing a contributor wrote is pasted into a shell script.

const { execFileSync } = require('child_process');
const fs = require('fs');

// The capital X marks the part to bump. Biggest first, matched exactly.
const MARKERS = [['major', '(X.0.0)'], ['minor', '(x.X.0)'], ['patch', '(x.x.X)']];

// What ends up in, or shapes, the packaged app: package.json's build.files,
// plus the icons, the afterPack and DMG scripts, the Flatpak packaging and the package files.
const APP_FILE = /^(electron|public|assets)\/|^[^/]+\.js$|^package(-lock)?\.json$|^scripts\/(adhoc-sign|dmg-lzma)\.js$|^packaging\//;

const bumpOf = lines => (MARKERS.find(([, marker]) => lines.some(l => l.includes(marker))) || [null])[0];
const isBeta = lines => lines.some(l => /\[beta\]/i.test(l));
const markerLines = lines => lines.filter(l => bumpOf([l]) || isBeta([l]));

function bumpVersion(version, bump) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`Not a release version: ${version}`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function betaVersion(lastVersion, bump, tags) {
  const base = bumpVersion(lastVersion, bump || 'patch');
  const used = tags.map(t => /^v?(\d+\.\d+\.\d+)-b(\d+)$/.exec(t)).filter(m => m && m[1] === base).map(m => Number(m[2]));
  return `${base}-b${Math.max(0, ...used) + 1}`;
}

/** subjects: first lines of the pushed commits. A body that only explains the markers must not trigger them. */
function planRelease({ event, branch, subjects = [], files = [], lastVersion, tags = [], inputBump = '', inputBeta = false }) {
  const plan = (mode, version = '', publish = false) =>
    ({ mode, version, tag: version && `v${version}`, prerelease: mode === 'beta', publish });

  if (event === 'workflow_dispatch') {
    if (inputBeta) return plan('beta', betaVersion(lastVersion, inputBump, tags));
    if (inputBump) return plan('release', bumpVersion(lastVersion, inputBump));
    return plan('build');
  }
  const bump = bumpOf(subjects);
  if (branch === 'stable') {
    if (bump) return plan('release', bumpVersion(lastVersion, bump));
    return plan(files.some(f => APP_FILE.test(f)) ? 'build' : 'none');
  }
  // The only thing published without a person pressing the button.
  if (branch === 'dev' && isBeta(subjects)) return plan('beta', betaVersion(lastVersion, bump, tags), true);
  return plan('none');
}

module.exports = { planRelease, markerLines };

if (require.main === module) {
  const env = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = s => (s || '').split('\n').map(l => l.trim()).filter(Boolean);

  if (process.argv[2] === 'plan') {
    let subjects = [], files = [];
    if (env.EVENT === 'push') {
      // A new branch (all zeros) or a force push whose old head is gone falls
      // back to the head commit alone.
      let known = !/^0*$/.test(env.BEFORE || '');
      if (known) try { git('cat-file', '-e', `${env.BEFORE}^{commit}`); } catch { known = false; }
      subjects = lines(known ? git('log', '--format=%s', `${env.BEFORE}..${env.AFTER}`) : git('log', '-1', '--format=%s', env.AFTER));
      files = lines(known ? git('diff', '--name-only', env.BEFORE, env.AFTER) : git('diff-tree', '--no-commit-id', '--name-only', '-r', '--root', env.AFTER));
    }
    const plan = planRelease({
      event: env.EVENT, branch: env.BRANCH, subjects, files,
      lastVersion: (env.LAST_VERSION || '').replace(/^v/, ''), tags: lines(env.TAGS),
      inputBump: env.INPUT_BUMP, inputBeta: env.INPUT_BETA === 'true',
    });
    const out = Object.entries(plan).map(([k, v]) => `${k}=${v}\n`).join('');
    process.stdout.write(out);
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, out);
  } else if (process.argv[2] === 'check-pr') {
    // The title counts too: a squash merge makes it the commit's first line.
    const found = markerLines([env.TITLE || '', ...lines(git('log', '--format=%s', `${env.BASE}..${env.HEAD}`))]);
    if (found.length) {
      console.error('Release markers are for the maintainer only. Remove them from the pull request title and commit first lines:');
      for (const line of found) console.error(`  ${line}`);
      process.exit(1);
    }
    console.log('No release markers.');
  } else {
    console.error('Usage: node scripts/release-plan.js plan|check-pr');
    process.exit(2);
  }
}
