// Preloaded only by the Windows duplicate-launch tests. The copied Node executable
// stands in for the installed browser, including its delayed IPC endpoint.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const data = process.env.INBOX_LAUNCH_FIXTURE;

if (data && path.basename(process.execPath) === 'Odysseus.exe') {
  const { startHestiaControl } = require('../../../odysseus/src/main/hestia-control.js');
  setTimeout(() => {
    const control = startHestiaControl({
      directory: path.join(data, '.atlas-odysseus'),
      openHome(url) {
        fs.writeFileSync(path.join(data, 'opened'), url);
        setImmediate(() => control.close());
      },
    });
    setTimeout(() => control.close(), 5000).unref();
  }, 650);
} else if (data) {
  // Keep the OS fallback off the desktop and record when its callback completes.
  const execFile = childProcess.execFile;
  childProcess.execFile = function (file, args, options, callback) {
    if (file !== 'cmd') return execFile.apply(this, arguments);
    setTimeout(() => {
      fs.writeFileSync(path.join(data, 'fallback'), JSON.stringify(args));
      callback(null);
    }, 650);
  };
  require('node:module').syncBuiltinESMExports();
}
