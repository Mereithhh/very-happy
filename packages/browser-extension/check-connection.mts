// Exercise the installed extension through the daemon's actual local connector.
// No account, relay, model or web automation is involved in this diagnostic.
import { randomBytes } from 'node:crypto';
import { connectChrome } from '../happy-cli/src/browser/chrome';

const code = randomBytes(4).toString('hex').toUpperCase();
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 90_000);
process.once('SIGINT', () => controller.abort());
console.log('Check this code in Chrome:', code.slice(0, 4), code.slice(4));
console.log('Choose one ordinary test tab. Only the number of connected tabs will be printed.');
try {
    let done!: () => void;
    const disconnected = new Promise<void>(resolve => { done = resolve; });
    const tabs = await connectChrome(code, controller.signal, done);
    console.log('Connected tabs:', tabs.count());
    console.log('Choose Take over in the extension. This check also stops after 90 seconds.');
    await disconnected;
    console.log('Disconnected.');
} catch {
    console.error('No connection. Check the active Chrome profile and the extension, then try again.');
    process.exitCode = 1;
} finally {
    clearTimeout(timeout);
    controller.abort();
}
