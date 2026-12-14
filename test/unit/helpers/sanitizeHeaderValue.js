import assert from 'assert';
import AxiosHeaders from '../../../lib/core/AxiosHeaders.js';
import {
  sanitizeHeaderValue,
  sanitizeByteStringHeaderValue,
  toByteStringHeaderObject
} from '../../../lib/helpers/sanitizeHeaderValue.js';

describe('helpers::sanitizeHeaderValue', function () {
  it('should strip C0 control characters and DEL but keep Unicode', function () {
    assert.strictEqual(sanitizeHeaderValue('\t 请求\r\nInjected: yes\u0000\u007f用户 '), '请求Injected: yes用户');
  });

  it('should strip CR/LF and non-latin1 characters from byte string header values', function () {
    assert.strictEqual(sanitizeByteStringHeaderValue('ok\r\nInjected: yes'), 'okInjected: yes');
    // U+010D / U+010A would truncate to CR / LF bytes if written as latin1
    assert.strictEqual(sanitizeByteStringHeaderValue('okčĊInjected: yes'), 'okInjected: yes');
    assert.strictEqual(sanitizeByteStringHeaderValue('请求用户'), '');
    assert.strictEqual(sanitizeByteStringHeaderValue('naïve'), 'naïve');
  });

  it('should sanitize every header value when converting to a byte string header object', function () {
    const headers = new AxiosHeaders({
      'x-test': 'okčĊInjected: yes',
      'x-name': '请求用户',
      'set-cookie': ['a=1', 'b=2čĊInjected: yes']
    });

    const result = toByteStringHeaderObject(headers);

    assert.strictEqual(result['x-test'], 'okInjected: yes');
    assert.strictEqual(result['x-name'], '');
    assert.deepStrictEqual(result['set-cookie'], ['a=1', 'b=2Injected: yes']);
  });
});
