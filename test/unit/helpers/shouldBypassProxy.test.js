import assert from 'assert';
import shouldBypassProxy from '../../../lib/helpers/shouldBypassProxy.js';

const originalNoProxy = process.env.no_proxy;
const originalNOProxy = process.env.NO_PROXY;

const setNoProxy = (value) => {
  process.env.no_proxy = value;
  process.env.NO_PROXY = value;
};

afterEach(() => {
  if (originalNoProxy === undefined) {
    delete process.env.no_proxy;
  } else {
    process.env.no_proxy = originalNoProxy;
  }

  if (originalNOProxy === undefined) {
    delete process.env.NO_PROXY;
  } else {
    process.env.NO_PROXY = originalNOProxy;
  }
});

describe('helpers::shouldBypassProxy', () => {
  it('should bypass proxy for localhost with a trailing dot', () => {
    setNoProxy('localhost,127.0.0.1,::1');

    assert.strictEqual(shouldBypassProxy('http://localhost.:8080/'), true);
  });

  it('should bypass proxy for bracketed ipv6 loopback', () => {
    setNoProxy('localhost,127.0.0.1,::1');

    assert.strictEqual(shouldBypassProxy('http://[::1]:8080/'), true);
  });

  it('should support bracketed ipv6 entries in no_proxy', () => {
    setNoProxy('[::1]');

    assert.strictEqual(shouldBypassProxy('http://[::1]:8080/'), true);
  });

  it('should bypass proxy for 127.0.0.1 when no_proxy contains localhost', () => {
    setNoProxy('localhost');

    assert.strictEqual(shouldBypassProxy('http://127.0.0.1:7777/'), true);
  });

  it('should bypass proxy for [::1] when no_proxy contains localhost', () => {
    setNoProxy('localhost');

    assert.strictEqual(shouldBypassProxy('http://[::1]:7777/'), true);
  });

  it('should bypass proxy for localhost when no_proxy contains 127.0.0.1', () => {
    setNoProxy('127.0.0.1');

    assert.strictEqual(shouldBypassProxy('http://localhost:7777/'), true);
  });

  it('should bypass proxy for localhost when no_proxy contains ::1', () => {
    setNoProxy('::1');

    assert.strictEqual(shouldBypassProxy('http://localhost:7777/'), true);
  });

  it('should match wildcard and explicit ports', () => {
    setNoProxy('*.example.com,localhost:8080');

    assert.strictEqual(shouldBypassProxy('http://api.example.com/'), true);
    assert.strictEqual(shouldBypassProxy('http://localhost:8080/'), true);
    assert.strictEqual(shouldBypassProxy('http://localhost:8081/'), false);
  });

  it('should bypass proxy for 127.0.0.0/8 subnet when no_proxy contains 127.0.0.1 (GHSA-pmwg-cvhr-8vh7)', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.0.0.100:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.1.2.3:9191/secret'), true);
    assert.strictEqual(shouldBypassProxy('http://127.255.255.254:9191/secret'), true);
  });

  it('should bypass proxy for 127.0.0.0/8 subnet when no_proxy contains localhost', function () {
    setNoProxy('localhost');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:7777/'), true);
    assert.strictEqual(shouldBypassProxy('http://127.1.2.3:7777/'), true);
  });

  it('should NOT bypass for non-loopback IPv4 addresses', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://128.0.0.1:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://126.255.255.255:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://10.0.0.1:9191/'), false);
    assert.strictEqual(shouldBypassProxy('http://192.168.1.1:9191/'), false);
  });

  it('should NOT treat malformed 127-prefixed values as loopback', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://example.com/'), false);
  });

  it('should bypass proxy for full-form IPv6 loopback 0:0:0:0:0:0:0:1', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://[0:0:0:0:0:0:0:1]:8080/'), true);
  });

  it('should bypass proxy for IPv4-mapped IPv6 loopback ::ffff:127.0.0.1', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://[::ffff:127.0.0.1]:8080/'), true);
  });

  it('should treat 127.x.x.x as cross-equivalent to localhost and ::1', function () {
    setNoProxy('::1');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.5:7777/'), true);
  });

  it('should still respect explicit port mismatch on no_proxy entries', function () {
    setNoProxy('127.0.0.1:8080');
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:8080/'), true);
    assert.strictEqual(shouldBypassProxy('http://127.0.0.2:9090/'), false);
  });

  it('should not bypass for hosts that merely contain 127 in other octets', function () {
    setNoProxy('localhost,127.0.0.1,::1');
    assert.strictEqual(shouldBypassProxy('http://10.0.0.127:8080/'), false);
    assert.strictEqual(shouldBypassProxy('http://200.127.0.1:8080/'), false);
  });

  // IPv4-mapped IPv6 normalization: an attacker (or naive caller) can use the
  // IPv4-mapped IPv6 representation of an address (e.g. ::ffff:192.168.1.5)
  // to dodge a NO_PROXY policy expressed in IPv4 form, or vice-versa. After
  // canonicalising both sides, equivalent addresses compare equal.
  describe('IPv4-mapped IPv6 normalization', () => {
    it('should bypass via IPv4-mapped IPv6 request when NO_PROXY uses the IPv4 form', () => {
      setNoProxy('192.168.1.5');

      assert.strictEqual(shouldBypassProxy('http://[::ffff:192.168.1.5]/'), true);
    });

    it('should bypass via Node-normalised IPv4-mapped hex request against an IPv4 NO_PROXY', () => {
      // Node's URL parser canonicalises [::ffff:192.168.1.5] → [::ffff:c0a8:105].
      // The hex form must unmap to 192.168.1.5 to match the entry.
      setNoProxy('192.168.1.5');

      assert.strictEqual(shouldBypassProxy('http://[::ffff:c0a8:105]/'), true);
    });

    it('should bypass via plain IPv4 request when NO_PROXY uses the IPv4-mapped IPv6 dotted form', () => {
      setNoProxy('::ffff:192.168.1.5');

      assert.strictEqual(shouldBypassProxy('http://192.168.1.5/'), true);
    });

    it('should bypass via plain IPv4 request when NO_PROXY uses the IPv4-mapped IPv6 hex form', () => {
      setNoProxy('::ffff:a00:1');

      assert.strictEqual(shouldBypassProxy('http://10.0.0.1/'), true);
    });

    it('should bypass via plain IPv4 request when NO_PROXY uses a bracketed IPv4-mapped IPv6 entry', () => {
      setNoProxy('[::ffff:192.168.1.5]');

      assert.strictEqual(shouldBypassProxy('http://192.168.1.5/'), true);
    });

    it('should treat the uncompressed 0:0:0:0:0:ffff:<v4> form as equivalent', () => {
      setNoProxy('0:0:0:0:0:ffff:10.0.0.1');

      assert.strictEqual(shouldBypassProxy('http://10.0.0.1/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:10.0.0.1]/'), true);
    });

    it('should treat compressed zero-prefix IPv4-mapped IPv6 dotted forms as equivalent', () => {
      for (const entry of [
        '0::ffff:192.168.1.5',
        '0:0::ffff:192.168.1.5',
        '0:0:0::ffff:192.168.1.5',
        '0:0:0:0::ffff:192.168.1.5',
      ]) {
        setNoProxy(entry);

        assert.strictEqual(shouldBypassProxy('http://192.168.1.5/'), true);
      }
    });

    it('should treat compressed zero-prefix IPv4-mapped IPv6 hex forms as equivalent', () => {
      for (const entry of [
        '0::ffff:c0a8:105',
        '0:0::ffff:c0a8:105',
        '0:0:0::ffff:c0a8:105',
        '0:0:0:0::ffff:c0a8:105',
      ]) {
        setNoProxy(entry);

        assert.strictEqual(shouldBypassProxy('http://192.168.1.5/'), true);
      }
    });

    it('should support compressed bracketed IPv4-mapped IPv6 entries with explicit ports', () => {
      setNoProxy('[0:0::ffff:192.168.1.5]:8080');

      assert.strictEqual(shouldBypassProxy('http://192.168.1.5:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://192.168.1.5:9090/'), false);
    });

    it('should NOT cross-match unrelated addresses', () => {
      setNoProxy('192.168.1.5');

      // Different IPv4 address inside an IPv4-mapped form must not bypass.
      assert.strictEqual(shouldBypassProxy('http://[::ffff:192.168.1.6]/'), false);
      // Non-mapped IPv6 must not be treated as IPv4.
      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]/'), false);
    });

    it('should leave non-mapped IPv6 addresses comparing as IPv6', () => {
      setNoProxy('2001:db8::1');

      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]/'), true);
      assert.strictEqual(shouldBypassProxy('http://[2001:db8::2]/'), false);
    });

    it('should bypass proxy for IPv4-mapped IPv6 loopback when IPv4 is listed', () => {
      setNoProxy('127.0.0.1');

      assert.strictEqual(shouldBypassProxy('http://[::ffff:127.0.0.1]/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:7f00:1]/'), true);
    });

    it('should bypass proxy for IPv4-mapped IPv6 metadata address when IPv4 is listed', () => {
      setNoProxy('169.254.169.254');

      assert.strictEqual(shouldBypassProxy('http://[::ffff:a9fe:a9fe]/latest/meta-data/'), true);
    });

    it('should support IPv4-mapped IPv6 entries in no_proxy', () => {
      setNoProxy('[::ffff:7f00:1]');

      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:127.0.0.1]:8080/'), true);
    });

    it('should keep IPv4-mapped IPv6 no_proxy entries port-aware', () => {
      setNoProxy('[::ffff:7f00:1]:8080');

      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:7f00:1]:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:7f00:1]:8081/'), false);
    });

    it('should normalise IPv4-mapped IPv6 no_proxy entries regardless of hex case', () => {
      setNoProxy('[::FFFF:7F00:1]');

      assert.strictEqual(shouldBypassProxy('http://127.0.0.1:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[::ffff:7f00:1]:8080/'), true);
    });
  });

  // GHSA-g987-ghpm-49w8: request hostnames are canonicalized by the WHATWG URL
  // parser (punycode for IDN, compressed lowercase IPv6), so NO_PROXY entries
  // must be canonicalized the same way or the bypass policy silently fails.
  describe('equivalent host spellings in no_proxy entries', () => {
    it('should match equivalent host spellings in bypass entries', () => {
      [
        ['bücher.example', 'http://xn--bcher-kva.example/', true],
        ['xn--bcher-kva.example', 'http://bücher.example/', true],
        ['.bücher.example', 'http://child.xn--bcher-kva.example/', true],
        ['*.bücher.example:8080', 'http://child.bücher.example:8080/', true],
        ['*.bücher.example:8080', 'http://child.bücher.example:8081/', false],
        ['bücher.example', 'http://other.example/', false],
        ['[2001:0db8:0000:0000:0000:0000:0000:0001]', 'http://[2001:db8::1]/', true],
        ['2001:db8:0:0:0:0:0:1', 'http://[2001:db8::1]/', true],
        ['[2001:db8:0:0:0:0:0:1]:8080', 'http://[2001:db8::1]:8081/', false],
        ['[2001:db8::1]', 'http://[2001:db8::2]/', false],
      ].forEach(([entry, location, expected]) => {
        setNoProxy(entry);

        assert.strictEqual(shouldBypassProxy(location), expected, entry);
      });
    });

    it('should bypass proxy for a Unicode (IDN) no_proxy entry', () => {
      setNoProxy('internal.bücher.example');

      assert.strictEqual(shouldBypassProxy('http://internal.bücher.example/'), true);
      assert.strictEqual(shouldBypassProxy('http://internal.xn--bcher-kva.example/'), true);
    });

    it('should bypass proxy for a Unicode (IDN) no_proxy entry with a trailing dot', () => {
      setNoProxy('bücher.example.');

      assert.strictEqual(shouldBypassProxy('http://bücher.example/'), true);
    });

    it('should bypass proxy for an expanded IPv6 no_proxy entry with an explicit port', () => {
      setNoProxy('[2001:db8:0:0:0:0:0:1]:8080');

      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]:8080/'), true);
      assert.strictEqual(shouldBypassProxy('http://[2001:db8::1]:8081/'), false);
    });

    it('should bypass proxy for an uppercase zero-padded IPv6 no_proxy entry', () => {
      setNoProxy('FD00:0000:0000:0000:0000:0000:0000:00AB');

      assert.strictEqual(shouldBypassProxy('http://[fd00::ab]/'), true);
      assert.strictEqual(shouldBypassProxy('http://[fd00::ac]/'), false);
    });
  });
});
