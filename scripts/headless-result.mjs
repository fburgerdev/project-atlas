import { spawn } from 'node:child_process';
import { once } from 'node:events';

// The page reports after its last assertion. Browser startup and teardown
// have separate deadlines so a renderer cannot hold the suite open.
export async function headlessResult(browser, args, result) {
  const child = spawn(browser, ['--headless', '--remote-debugging-pipe', ...args], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  child.stdio[3].on('error', () => {}); // The browser may already have exited.
  child.stdio[4].resume();
  const closed = once(child, 'close');
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Page did not report its result')), 45000);
    });
    return await Promise.race([result, deadline, closed.then(() => { throw Error('Browser exited before reporting'); })]);
  } finally {
    clearTimeout(timer);
    const forceExit = setTimeout(() => child.kill(), 5000);
    try {
      child.stdio[3].end(JSON.stringify({ id: 1, method: 'Browser.close' }) + '\0');
      await closed;
    } finally {
      clearTimeout(forceExit);
    }
  }
}
