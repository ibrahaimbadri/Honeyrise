/**
 * Build wrapper.
 *
 * Vite's Windows path handling runs `exec("net use")` once to map network
 * drives. In restricted environments that spawn is blocked and the build dies
 * before it starts. We replace the callback form with an inert version that
 * reports no mapped drives, which is exactly what it does on a normal machine
 * without network drives.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const childProcess = require('node:child_process');

const originalExec = childProcess.exec;
childProcess.exec = function patchedExec(command, options, callback) {
  if (typeof command === 'string' && command.trim().toLowerCase().startsWith('net use')) {
    const done = typeof options === 'function' ? options : callback;
    if (typeof done === 'function') {
      process.nextTick(() => done(null, '', ''));
    }
    return { on() {}, kill() {}, pid: 0 };
  }
  return originalExec.call(childProcess, command, options, callback);
};

const { build } = await import('vite');
await build();
