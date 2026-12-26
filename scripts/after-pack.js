// Runs once the app folder is packed, before it is made into installers.

const fs = require('fs');
const path = require('path');
const adhocSign = require('./adhoc-sign').default;

// Puts linux-launcher.sh where the executable was. Only when a tarball is being
// built (the AppImage is made from the same folder): the Flatpak packs with
// --dir, and Zypak runs the executable itself there.
function addLinuxLauncher({ electronPlatformName, appOutDir, targets }) {
  if (electronPlatformName !== 'linux' || !targets.some(t => t.name === 'tar.gz')) return;
  const exe = path.join(appOutDir, 'cha0s-stream');
  fs.renameSync(exe, `${exe}-bin`);
  fs.copyFileSync(path.join(__dirname, 'linux-launcher.sh'), exe);
  fs.chmodSync(exe, 0o755);
}

exports.default = async function afterPack(context) {
  addLinuxLauncher(context);
  await adhocSign(context);
};
