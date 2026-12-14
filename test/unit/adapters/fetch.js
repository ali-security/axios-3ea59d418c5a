import assert from 'assert';
import {
  startHTTPServer,
  stopHTTPServer,
  SERVER_PORT,
  LOCAL_SERVER_URL,
  setTimeoutAsync,
  makeReadableStream,
  generateReadable,
  makeEchoStream
} from '../../helpers/server.js';
import axios from '../../../index.js';
import stream from "stream";
import {AbortController} from "abortcontroller-polyfill/dist/cjs-ponyfill.js";
import util from "util";

const pipelineAsync = util.promisify(stream.pipeline);

const fetchAxios = axios.create({
  baseURL: LOCAL_SERVER_URL,
  adapter: 'fetch'
});

let server;

describe('supports fetch with nodejs', function () {
  before(function () {
    if (typeof fetch !== 'function') {
      this.skip();
    }
  })

  afterEach(async function () {
    await stopHTTPServer(server);

    server = null;
  });

  it('should sanitize request headers containing CRLF characters', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          xTest: req.headers['x-test'],
          injected: Object.prototype.hasOwnProperty.call(req.headers, 'injected') ? req.headers.injected : null
        })
      );
    });

    const {data} = await fetchAxios.get('/', {
      headers: {
        'x-test': '\tok\r\nInjected: yes '
      }
    });

    assert.strictEqual(data.xTest, 'okInjected: yes');
    assert.strictEqual(data.injected, null);
  });

  it('should allow request interceptors to encode Unicode header values before fetch sends them', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          oprtName: req.headers.oprtname
        })
      );
    });

    const instance = axios.create({
      baseURL: LOCAL_SERVER_URL,
      adapter: 'fetch'
    });

    instance.interceptors.request.use((config) => {
      config.headers.oprtName = encodeURIComponent(config.headers.oprtName);
      return config;
    });

    const {data} = await instance.get('/', {
      headers: {
        oprtName: '请求用户'
      }
    });

    assert.strictEqual(data.oprtName, encodeURIComponent('请求用户'));
  });

  it('should sanitize unencoded Unicode headers before passing them to fetch', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          xTest: req.headers['x-test']
        })
      );
    });

    const {data} = await fetchAxios.get('/', {
      headers: {
        'x-test': '请求用户'
      }
    });

    assert.strictEqual(data.xTest, '');
  });

  describe('responses', async () => {
    it(`should support text response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'text'
      });

      assert.deepStrictEqual(data, originalData);
    });

    it(`should support arraybuffer response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'arraybuffer'
      });

      assert.deepStrictEqual(data, Uint8Array.from(await new TextEncoder().encode(originalData)).buffer);
    });

    it(`should support blob response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'blob'
      });

      assert.deepStrictEqual(data, new Blob([originalData]));
    });

    it(`should support stream response type`, async () => {
      const originalData = 'my data';

      server = await startHTTPServer((req, res) => res.end(originalData));

      const {data} = await fetchAxios.get('/', {
        responseType: 'stream'
      });

      assert.ok(data instanceof ReadableStream, 'data is not instanceof ReadableStream');

      let response = new Response(data);

      assert.deepStrictEqual(await response.text(), originalData);
    });

    it(`should support formData response type`, async function () {
      this.timeout(5000);

      const originalData = new FormData();

      originalData.append('x', '123');

      server = await startHTTPServer(async (req, res) => {

        const response = await new Response(originalData);

        res.setHeader('Content-Type', response.headers.get('Content-Type'));

        res.end(await response.text());
      });

      const {data} = await fetchAxios.get('/', {
        responseType: 'formdata'
      });

      assert.ok(data instanceof FormData, 'data is not instanceof FormData');

      assert.deepStrictEqual(Object.fromEntries(data.entries()), Object.fromEntries(originalData.entries()));
    });

    it(`should support json response type`, async () => {
      const originalData = {x: 'my data'};

      server = await startHTTPServer((req, res) => res.end(JSON.stringify(originalData)));

      const {data} = await fetchAxios.get('/', {
        responseType: 'json'
      });

      assert.deepStrictEqual(data, originalData);
    });
  });

  describe("progress", () => {
    describe('upload', function () {
      it('should support upload progress capturing', async function () {
        this.timeout(15000);

        server = await startHTTPServer({
          rate: 100 * 1024
        });

        let content = '';
        const count = 10;
        const chunk = "test";
        const chunkLength = Buffer.byteLength(chunk);
        const contentLength = count * chunkLength;

        const readable = stream.Readable.from(async function* () {
          let i = count;

          while (i-- > 0) {
            await setTimeoutAsync(1100);
            content += chunk;
            yield chunk;
          }
        }());

        const samples = [];

        const {data} = await fetchAxios.post('/', readable, {
          onUploadProgress: ({loaded, total, progress, bytes, upload}) => {
            console.log(`Upload Progress ${loaded} from ${total} bytes (${(progress * 100).toFixed(1)}%)`);

            samples.push({
              loaded,
              total,
              progress,
              bytes,
              upload
            });
          },
          headers: {
            'Content-Length': contentLength
          },
          responseType: 'text'
        });

        await setTimeoutAsync(500);

        assert.strictEqual(data, content);

        assert.deepStrictEqual(samples, Array.from(function* () {
          for (let i = 1; i <= 10; i++) {
            yield ({
              loaded: chunkLength * i,
              total: contentLength,
              progress: (chunkLength * i) / contentLength,
              bytes: 4,
              upload: true
            });
          }
        }()));
      });

      it('should not fail with get method', async() => {
        server = await startHTTPServer((req, res) => res.end('OK'));

        const {data} = await fetchAxios.get('/', {
          onUploadProgress() {

          }
        });

        assert.strictEqual(data, 'OK');
      });
    });

    describe('download', function () {
      it('should support download progress capturing', async function () {
        this.timeout(15000);

        server = await startHTTPServer({
          rate: 100 * 1024
        });

        let content = '';
        const count = 10;
        const chunk = "test";
        const chunkLength = Buffer.byteLength(chunk);
        const contentLength = count * chunkLength;

        const readable = stream.Readable.from(async function* () {
          let i = count;

          while (i-- > 0) {
            await setTimeoutAsync(1100);
            content += chunk;
            yield chunk;
          }
        }());

        const samples = [];

        const {data} = await fetchAxios.post('/', readable, {
          onDownloadProgress: ({loaded, total, progress, bytes, download}) => {
            console.log(`Download Progress ${loaded} from ${total} bytes (${(progress * 100).toFixed(1)}%)`);

            samples.push({
              loaded,
              total,
              progress,
              bytes,
              download
            });
          },
          headers: {
            'Content-Length': contentLength
          },
          responseType: 'text',
          maxRedirects: 0
        });

        await setTimeoutAsync(500);

        assert.strictEqual(data, content);

        assert.deepStrictEqual(samples, Array.from(function* () {
          for (let i = 1; i <= 10; i++) {
            yield ({
              loaded: chunkLength * i,
              total: contentLength,
              progress: (chunkLength * i) / contentLength,
              bytes: 4,
              download: true
            });
          }
        }()));
      });
    });
  });

  it('should support basic auth', async () => {
    server = await startHTTPServer((req, res) => res.end(req.headers.authorization));

    const user = 'foo';
    const headers = {Authorization: 'Bearer 1234'};
    const res = await axios.get('http://' + user + '@localhost:4444/', {headers: headers});

    const base64 = Buffer.from(user + ':', 'utf8').toString('base64');
    assert.equal(res.data, 'Basic ' + base64);
  });

  it("should support stream.Readable as a payload", async () => {
    server = await startHTTPServer();

    const {data} = await fetchAxios.post('/', stream.Readable.from('OK'));

    assert.strictEqual(data, 'OK');
  });

  describe('request aborting', function() {
    it('should be able to abort the request stream', async function () {
      server = await startHTTPServer({
        rate: 100000,
        useBuffering: true
      });

      const controller = new AbortController();

      setTimeout(() => {
        controller.abort();
      }, 500);

      await assert.rejects(async () => {
        await fetchAxios.post('/', makeReadableStream(), {
          responseType: 'stream',
          signal: controller.signal
        });
      }, /CanceledError/);
    });

    it('should be able to abort the response stream', async function () {
      server = await startHTTPServer((req, res) => {
        pipelineAsync(generateReadable(10000, 10), res);
      });

      const controller = new AbortController();

      setTimeout(() => {
        controller.abort(new Error('test'));
      }, 800);

      const {data} = await fetchAxios.get('/', {
        responseType: 'stream',
        signal: controller.signal
      });

      await assert.rejects(async () => {
        await data.pipeTo(makeEchoStream());
      }, /^(AbortError|CanceledError):/);
    });
  });

  it('should support a timeout', async () => {
    server = await startHTTPServer(async(req, res) => {
      await setTimeoutAsync(1000);
      res.end('OK');
    });

    const timeout = 500;

    const ts = Date.now();

    await assert.rejects(async() => {
      await fetchAxios('/', {
        timeout
      })
    }, /timeout/);

    const passed = Date.now() - ts;

    assert.ok(passed >= timeout - 5, `early cancellation detected (${passed} ms)`);
  });


  it('should combine baseURL and url', async () => {
    server = await startHTTPServer();

    const res = await fetchAxios('/foo');

    assert.equal(res.config.baseURL, LOCAL_SERVER_URL);
    assert.equal(res.config.url, '/foo');
  });

  it('should support params', async() => {
    server = await startHTTPServer((req, res) => res.end(req.url));

    const {data} = await fetchAxios.get('/?test=1', {
      params: {
        foo: 1,
        bar: 2
      }
    });

    assert.strictEqual(data, '/?test=1&foo=1&bar=2');
  });

  it('should handle fetch failed error as an AxiosError with ERR_NETWORK code', async () => {
    try{
      await fetchAxios('http://notExistsUrl.in.nowhere');
      assert.fail('should fail');
    } catch (err) {
      assert.strictEqual(String(err), 'AxiosError: Network Error');
      assert.strictEqual(err.cause && err.cause.code, 'ENOTFOUND');
    }
  });

  it('should get response headers', async () => {
    server = await startHTTPServer((req, res) => {
      res.setHeader('foo', 'bar');
      res.end(req.url)
    });

    const {headers} = await fetchAxios.get('/', {
      responseType: 'stream'
    });

    assert.strictEqual(headers.get('foo'), 'bar');
  });

  describe('prototype pollution gadgets', function () {
    it('should not use inherited Symbol.iterator for request headers', async function () {
      const originalFetch = globalThis.fetch;
      let capturedRequest;

      globalThis.fetch = async (request) => {
        capturedRequest = request;
        return new Response('ok');
      };

      try {
        Object.prototype[Symbol.iterator] = function* () {
          yield ['X-Injected', 'yes'];
          yield ['Authorization', 'Bearer CHANGED'];
        };

        const {data} = await fetchAxios.get('/', {
          headers: {
            Authorization: 'Bearer VALID_USER_TOKEN',
            'X-App': 'safe'
          }
        });

        assert.strictEqual(data, 'ok');
      } finally {
        delete Object.prototype[Symbol.iterator];
        globalThis.fetch = originalFetch;
      }

      assert.ok(capturedRequest, 'fetch was not invoked');
      assert.strictEqual(capturedRequest.headers.get('authorization'), 'Bearer VALID_USER_TOKEN');
      assert.strictEqual(capturedRequest.headers.get('x-app'), 'safe');
      assert.strictEqual(capturedRequest.headers.get('x-injected'), null);
    });

    it('should ignore inherited nested auth fields', async function () {
      server = await startHTTPServer((req, res) => res.end(req.headers.authorization));

      Object.defineProperty(Object.prototype, 'username', {
        value: 'inherited-user',
        configurable: true,
        writable: true
      });
      Object.defineProperty(Object.prototype, 'password', {
        value: 'inherited-pass',
        configurable: true,
        writable: true
      });

      try {
        const response = await fetchAxios.get('/', {
          auth: {}
        });

        assert.strictEqual(response.data, 'Basic Og==');
      } finally {
        delete Object.prototype.username;
        delete Object.prototype.password;
      }
    });
  });

  describe('size limits', function () {
    const makeUploadStream = (totalBytes, chunkSize = 512) => {
      let remaining = totalBytes;

      return new ReadableStream({
        pull(controller) {
          if (remaining <= 0) {
            controller.close();
            return;
          }

          const size = Math.min(chunkSize, remaining);
          remaining -= size;
          controller.enqueue(new Uint8Array(size));
        }
      });
    };

    const startCountingServer = (state) => startHTTPServer((req, res) => {
      req.on('data', (chunk) => {
        state.bytesReceived += chunk.length;
      });
      req.on('error', () => {});
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({received: state.bytesReceived}));
      });
    });

    it('should reject a streamed outbound body that exceeds maxBodyLength during upload', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      await assert.rejects(
        fetchAxios.post('/', makeUploadStream(2048), {
          maxBodyLength: 1024,
          headers: {'Content-Type': 'application/octet-stream'}
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.ok(
        state.bytesReceived <= 1024,
        `server should not receive more than maxBodyLength; got ${state.bytesReceived}`
      );
    });

    it('should not upload a 2MB ReadableStream past a 1KB maxBodyLength (advisory PoC)', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      const chunk = new Uint8Array(64 * 1024).fill(0x42);
      let remaining = 2 * 1024 * 1024;
      const body = new ReadableStream({
        pull(controller) {
          if (remaining <= 0) {
            controller.close();
            return;
          }

          const next = remaining >= chunk.length ? chunk : chunk.subarray(0, remaining);
          remaining -= next.length;
          controller.enqueue(next);
        }
      });

      let thrown;

      try {
        await axios.post(`${LOCAL_SERVER_URL}/upload`, body, {
          adapter: 'fetch',
          maxBodyLength: 1024,
          headers: {'content-type': 'application/octet-stream'}
        });
      } catch (err) {
        thrown = err;
      }

      assert.ok(thrown, 'upload should have been rejected');
      assert.strictEqual(thrown.code, 'ERR_BAD_REQUEST');
      assert.strictEqual(thrown.message, 'Request body larger than maxBodyLength limit');
      assert.ok(
        state.bytesReceived <= 1024,
        `server should not receive more than maxBodyLength; got ${state.bytesReceived}`
      );
    });

    it('should enforce maxBodyLength on a stream even when a smaller Content-Length is declared', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      await assert.rejects(
        // A caller-declared Content-Length that under-reports the real body
        // must not let an oversized stream slip past the limit.
        fetchAxios.post('/', makeUploadStream(8192), {
          maxBodyLength: 1024,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '500'
          }
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.ok(
        state.bytesReceived <= 1024,
        `server should not receive more than maxBodyLength; got ${state.bytesReceived}`
      );
    });

    it('should enforce maxBodyLength on a stream.Readable payload', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      await assert.rejects(
        fetchAxios.post('/', stream.Readable.from([Buffer.alloc(512), Buffer.alloc(512), Buffer.alloc(512)]), {
          maxBodyLength: 1024,
          headers: {'Content-Type': 'application/octet-stream'}
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.ok(
        state.bytesReceived <= 1024,
        `server should not receive more than maxBodyLength; got ${state.bytesReceived}`
      );
    });

    it('should reject a known-size outbound body that exceeds maxBodyLength before dispatch', async function () {
      let requested = false;
      server = await startHTTPServer((req, res) => {
        requested = true;
        res.end('ok');
      });

      await assert.rejects(
        fetchAxios.post('/', 'x'.repeat(2048), {
          maxBodyLength: 1024,
          headers: {
            'Content-Type': 'text/plain',
            'Content-Length': '1'
          }
        }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
          assert.strictEqual(err.message, 'Request body larger than maxBodyLength limit');
          return true;
        }
      );

      assert.strictEqual(requested, false);
    });

    it('should allow a streamed outbound body at or below maxBodyLength', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      const {data} = await fetchAxios.post('/', makeUploadStream(1024), {
        maxBodyLength: 1024,
        headers: {'Content-Type': 'application/octet-stream'}
      });

      assert.strictEqual(data.received, 1024);
    });

    it('should allow a known-size body at or below maxBodyLength', async function () {
      server = await startHTTPServer((req, res) => {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => res.end(body));
      });

      const {data} = await fetchAxios.post('/', 'hello', {
        maxBodyLength: 5
      });

      assert.strictEqual(data, 'hello');
    });

    it('should not limit streamed uploads when maxBodyLength is unlimited', async function () {
      const state = {bytesReceived: 0};
      server = await startCountingServer(state);

      const {data} = await fetchAxios.post('/', makeUploadStream(4096), {
        headers: {'Content-Type': 'application/octet-stream'}
      });

      assert.strictEqual(data.received, 4096);
    });
  });

  describe('size limits (GHSA-777c-7fjr-54vf)', () => {
    it('should reject an outbound body that exceeds maxBodyLength with ERR_BAD_REQUEST', async () => {
      const server = await startHTTPServer(
        (req, res) => {
          res.end('ok');
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.post(`${LOCAL_SERVER_URL}/`, 'A'.repeat(2048), {
            maxBodyLength: 1024,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_REQUEST');
            assert.match(err.message, /Request body larger than maxBodyLength limit/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a response whose Content-Length exceeds maxContentLength with ERR_BAD_RESPONSE', async () => {
      const payload = 'A'.repeat(8 * 1024);
      const server = await startHTTPServer(
        (req, res) => {
          res.setHeader('Content-Length', Buffer.byteLength(payload));
          res.end(payload);
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
            maxContentLength: 1024,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
            assert.match(err.message, /maxContentLength size of 1024 exceeded/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a chunked response that exceeds maxContentLength during streaming', async () => {
      const server = await startHTTPServer(
        (req, res) => {
          // Omit content-length so the cheap pre-check cannot fire; force
          // the stream-based enforcement path.
          res.setHeader('Transfer-Encoding', 'chunked');
          const chunk = 'B'.repeat(1024);
          let sent = 0;
          const writeNext = () => {
            if (sent >= 8) {
              return res.end();
            }
            sent++;
            res.write(chunk, writeNext);
          };
          writeNext();
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
            maxContentLength: 512,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
            assert.match(err.message, /maxContentLength size of 512 exceeded/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a chunked arraybuffer response that exceeds maxContentLength during streaming', async () => {
      const server = await startHTTPServer(
        (req, res) => {
          res.setHeader('Transfer-Encoding', 'chunked');
          const chunk = Buffer.alloc(1024, 0x42);
          let sent = 0;
          const writeNext = () => {
            if (sent >= 8) {
              return res.end();
            }
            sent++;
            res.write(chunk, writeNext);
          };
          writeNext();
        },
        { port: SERVER_PORT }
      );

      try {
        await assert.rejects(
          fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
            responseType: 'arraybuffer',
            maxContentLength: 512,
          }),
          (err) => {
            assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
            assert.match(err.message, /maxContentLength size of 512 exceeded/);
            return true;
          }
        );
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should reject a data: URL whose decoded size exceeds maxContentLength (base64)', async () => {
      const payload = 'A'.repeat(4096);
      const dataUrl = 'data:application/octet-stream;base64,' + Buffer.from(payload).toString('base64');

      // Use a dedicated instance without baseURL — combineURLs would otherwise
      // prepend baseURL to a data: URL and neutralise the pre-check.
      const bareAxios = axios.create({ adapter: 'fetch' });

      await assert.rejects(
        bareAxios.get(dataUrl, { maxContentLength: 16 }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
          assert.match(err.message, /maxContentLength size of 16 exceeded/);
          return true;
        }
      );
    });

    it('should reject a data: URL whose body size exceeds maxContentLength (non-base64)', async () => {
      const dataUrl = 'data:text/plain,' + 'X'.repeat(4096);

      const bareAxios = axios.create({ adapter: 'fetch' });

      await assert.rejects(
        bareAxios.get(dataUrl, { maxContentLength: 16 }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
          assert.match(err.message, /maxContentLength size of 16 exceeded/);
          return true;
        }
      );
    });

    it('should reject a data: URL with an upper-case scheme that exceeds maxContentLength', async () => {
      // The URL parser normalises the scheme, so fetch still resolves this as a
      // data: URL; the streamed byte count must catch it even if the cheap
      // up-front prefix check does not.
      const dataUrl = 'DATA:text/plain,' + 'X'.repeat(4096);

      const bareAxios = axios.create({ adapter: 'fetch' });

      await assert.rejects(
        bareAxios.get(dataUrl, { maxContentLength: 16 }),
        (err) => {
          assert.strictEqual(err.code, 'ERR_BAD_RESPONSE');
          assert.match(err.message, /maxContentLength size of 16 exceeded/);
          return true;
        }
      );
    });

    it('should allow a response at or below maxContentLength', async () => {
      const payload = 'ok';
      const server = await startHTTPServer(
        (req, res) => {
          res.end(payload);
        },
        { port: SERVER_PORT }
      );

      try {
        const { data } = await fetchAxios.get(`${LOCAL_SERVER_URL}/`, {
          maxContentLength: 1024,
        });
        assert.strictEqual(data, payload);
      } finally {
        await stopHTTPServer(server);
      }
    });

    it('should allow a body at or below maxBodyLength', async () => {
      const payload = 'hello';
      let received;
      const server = await startHTTPServer(
        (req, res) => {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            received = Buffer.concat(chunks).toString();
            res.end('ok');
          });
        },
        { port: SERVER_PORT }
      );

      try {
        await fetchAxios.post(`${LOCAL_SERVER_URL}/`, payload, {
          maxBodyLength: 1024,
        });
        assert.strictEqual(received, payload);
      } finally {
        await stopHTTPServer(server);
      }
    });
  });

});
