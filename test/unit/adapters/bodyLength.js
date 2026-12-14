import assert from 'assert';
import http from 'http';
import stream from 'stream';
import axios from '../../../index.js';

async function withUploadServer(run) {
  var received = [];
  var sockets = new Set();
  var server = http.createServer(function (req, res) {
    var chunks = [];
    var index = received.push(0) - 1;
    req.on('error', function () {});
    req.on('data', function (chunk) {
      received[index] += chunk.length;
      chunks.push(chunk);
    });
    req.on('end', function () {
      if (req.url === '/redirect') {
        res.writeHead(307, {Location: '/echo'});
        res.end();
      } else {
        res.end(Buffer.concat(chunks));
      }
    });
  });
  server.on('connection', function (socket) {
    sockets.add(socket);
    socket.on('close', function () {
      sockets.delete(socket);
    });
  });
  await new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    await run('http://127.0.0.1:' + server.address().port, received);
  } finally {
    sockets.forEach(function (socket) {
      socket.destroy();
    });
    await new Promise(function (resolve) {
      server.close(resolve);
    });
  }
}

// GHSA-h3x3-jpp4-wjp8: maxBodyLength must count encoded bytes on every
// transport, including the default follow-redirects transport, which counts
// string chunks in UTF-16 code units while Node writes them as UTF-8.
describe('encoded body length', function () {
  [
    {name: 'redirect-capable', options: {}},
    {name: 'native', options: {maxRedirects: 0}},
    {name: 'custom', options: {transport: http}}
  ].forEach(function (transport) {
    [
      {name: 'multibyte strings', chunks: ['éé']},
      {name: 'surrogate pairs', chunks: ['😀']},
      {name: 'mixed chunks', chunks: ['a', 'é', Buffer.from('b')]},
      {name: 'buffers', chunks: [Buffer.from('abcd')]}
    ].forEach(function (fixture) {
      it('limits ' + fixture.name + ' through the ' + transport.name + ' transport', async function () {
        await withUploadServer(async function (url, received) {
          await assert.rejects(
            axios.post(
              url,
              stream.Readable.from(fixture.chunks),
              Object.assign(
                {
                  proxy: false,
                  maxBodyLength: 3
                },
                transport.options
              )
            ),
            function (error) {
              return error.code === 'ERR_BAD_REQUEST' && /maxBodyLength/.test(error.message);
            }
          );
          assert.ok(
            received.every(function (length) {
              return length <= 3;
            })
          );
        });
      });
    });

    it('allows an exact byte limit through the ' + transport.name + ' transport', async function () {
      await withUploadServer(async function (url, received) {
        var response = await axios.post(
          url,
          stream.Readable.from(['é', 'é']),
          Object.assign(
            {
              proxy: false,
              maxBodyLength: 4
            },
            transport.options
          )
        );
        assert.strictEqual(response.data, 'éé');
        assert.deepStrictEqual(received, [4]);
      });
    });
  });

  it('replays an allowed encoded body across a redirect', async function () {
    await withUploadServer(async function (url, received) {
      var response = await axios.post(url + '/redirect', stream.Readable.from(['é', 'é']), {
        proxy: false,
        maxBodyLength: 4
      });
      assert.strictEqual(response.data, 'éé');
      assert.deepStrictEqual(received, [4, 4]);
    });
  });

  it('does not upload a large multibyte string stream past maxBodyLength over the default transport', async function () {
    await withUploadServer(async function (url, received) {
      // 1000 'é' characters are 1000 UTF-16 code units but 2000 UTF-8 bytes.
      var payload = new Array(1001).join('é');
      await assert.rejects(
        axios.post(url, stream.Readable.from([payload]), {
          proxy: false,
          maxBodyLength: 1500
        }),
        function (error) {
          return error.code === 'ERR_BAD_REQUEST' && /maxBodyLength/.test(error.message);
        }
      );
      assert.ok(
        received.every(function (length) {
          return length <= 1500;
        }),
        'server should not receive more than maxBodyLength; got ' + received.join(',')
      );
    });
  });
});
