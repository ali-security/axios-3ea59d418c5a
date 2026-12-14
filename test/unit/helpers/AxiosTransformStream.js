import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {execFile} from 'child_process';
import AxiosTransformStream from '../../../lib/helpers/AxiosTransformStream.js';

// Run an ES module source in a separate Node process. A throttled stream that
// stops making progress would otherwise starve this process' event loop, so the
// child is killed once the timeout elapses and the test fails instead of hanging.
function runModuleInChildProcess(source, options) {
  return new Promise(function (resolve, reject) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axios-transform-'));
    const file = path.join(dir, 'script.mjs');
    fs.writeFileSync(file, source);

    const cleanup = function () {
      try {
        fs.unlinkSync(file);
        fs.rmdirSync(dir);
      } catch (e) {
        // ignore cleanup errors
      }
    };

    execFile(
      process.execPath,
      [file],
      Object.assign({timeout: 3000, killSignal: 'SIGKILL'}, options),
      function (error, stdout, stderr) {
        cleanup();
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          return reject(error);
        }
        resolve(stdout);
      }
    );
  });
}

const moduleURL = new URL('../../../lib/helpers/AxiosTransformStream.js', import.meta.url).href;

function collectChunks(options, size) {
  return new Promise(function (resolve, reject) {
    var stream = new AxiosTransformStream(options);
    var chunks = [];
    var progress = [];
    stream.on('data', function (chunk) {
      chunks.push(chunk.length);
    });
    stream.on('progress', function (loaded) {
      progress.push(loaded);
    });
    stream.on('error', reject);
    stream.on('end', function () {
      resolve({ chunks: chunks, progress: progress });
    });
    stream.end(Buffer.alloc(size));
  });
}

describe('helpers::AxiosTransformStream', function () {
  [1, 100].forEach(function (tailSize) {
    it(
      'keeps an unlimited stream tail of ' + tailSize + ' bytes in its original chunk',
      async function () {
        var result = await collectChunks({ chunkSize: 16 }, 16 + tailSize);
        assert.deepStrictEqual(result.chunks, [16 + tailSize]);
        assert.deepStrictEqual(result.progress, [16 + tailSize]);
      }
    );
  });

  it('retains a configured minimum tail size for unlimited streams', async function () {
    var result = await collectChunks({ chunkSize: 16, minChunkSize: 3 }, 19);
    assert.deepStrictEqual(result.chunks, [19]);
    assert.deepStrictEqual(result.progress, [19]);
  });

  it('splits tails above the configured minimum', async function () {
    var result = await collectChunks({ chunkSize: 16, minChunkSize: 3 }, 20);
    assert.deepStrictEqual(result.chunks, [16, 4]);
    assert.deepStrictEqual(result.progress, [16, 20]);
  });

  it('retains the explicitly disabled minimum tail size', async function () {
    var result = await collectChunks({ chunkSize: 16, minChunkSize: false }, 17);
    assert.deepStrictEqual(result.chunks, [16, 1]);
    assert.deepStrictEqual(result.progress, [16, 17]);
  });

  [25, 50].forEach(function (rate) {
    it('finishes output across short accounting windows at a rate of ' + rate, function () {
      var source = [
        'import Transform from ' + JSON.stringify(moduleURL) + ';',
        'var started = Date.now();',
        'var stream = new Transform({maxRate: ' + rate + ', timeWindow: 20});',
        'var chunks = [];',
        'stream.on("data", function(chunk) {',
        '  chunks.push({bytes: chunk.length, elapsed: Date.now() - started});',
        '});',
        'stream.on("error", function(error) { throw error; });',
        'stream.on("end", function() { console.log(JSON.stringify(chunks)); });',
        'stream.end(Buffer.alloc(5));',
      ].join('\n');

      return runModuleInChildProcess(source).then(function (stdout) {
        var chunks = JSON.parse(stdout);
        assert.ok(chunks.length > 1);
        assert.strictEqual(chunks[0].bytes, 1);
        assert.ok(chunks[1].elapsed >= 20);
        assert.strictEqual(
          chunks.reduce(function (bytes, chunk) {
            return bytes + chunk.bytes;
          }, 0),
          5
        );
      });
    });
  });

  it('finishes output with a fractional allowance and no minimum chunk size', function () {
    var source = [
      'import Transform from ' + JSON.stringify(moduleURL) + ';',
      'var stream = new Transform({maxRate: 25, timeWindow: 20, minChunkSize: false});',
      'var bytes = 0;',
      'stream.on("data", function(chunk) { bytes += chunk.length; });',
      'stream.on("error", function(error) { throw error; });',
      'stream.on("end", function() { console.log(bytes); });',
      'stream.end(Buffer.alloc(5));',
    ].join('\n');

    return runModuleInChildProcess(source).then(function (stdout) {
      assert.strictEqual(Number(stdout.trim()), 5);
    });
  });

  [0.5, 1, 1.5].forEach(function (rate) {
    it('services a timer after the leading byte at a rate of ' + rate, function () {
      // This checks event-loop responsiveness before the first 500ms window
      // rolls over. Only the leading byte should be emitted before cleanup.
      var source =
        'import Transform from ' +
        JSON.stringify(moduleURL) +
        ';' +
        'var stream = new Transform({maxRate: ' +
        rate +
        '});' +
        'var bytes = 0; stream.on("data", function(chunk) {bytes += chunk.length;});' +
        'stream.end(Buffer.alloc(101));' +
        'setTimeout(function() { stream.destroy(); console.log(bytes); }, 30);';
      return runModuleInChildProcess(source).then(function (stdout) {
        assert.strictEqual(Number(stdout.trim()), 1);
      });
    });
  });
});
