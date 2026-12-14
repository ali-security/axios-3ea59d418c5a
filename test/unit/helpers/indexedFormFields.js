import assert from 'assert';
import axios from '../../../index.js';
import utils from '../../../lib/utils.js';
import toFormData from '../../../lib/helpers/toFormData.js';
import formDataToJSON from '../../../lib/helpers/formDataToJSON.js';
import AxiosHeaders from '../../../lib/core/AxiosHeaders.js';

function convertFields(entries) {
  var fields = Object.create({
    append: function () {},
    toString: function () {
      return '[object FormData]';
    },
    entries: function () {
      return entries[Symbol.iterator]();
    }
  });
  fields[Symbol.iterator] = fields.entries;
  return formDataToJSON(fields);
}

function FormDataMock(entries) {
  this._entries = entries;
}
FormDataMock.prototype.append = function () {};
FormDataMock.prototype.toString = function () {
  return '[object FormData]';
};
FormDataMock.prototype[Symbol.iterator] = function () {
  var entries = this._entries;
  var index = 0;
  return {
    next: function () {
      return index < entries.length ? {value: entries[index++], done: false} : {done: true};
    }
  };
};
FormDataMock.prototype.entries = FormDataMock.prototype[Symbol.iterator];

function multipartEntries(value) {
  var entries = [];
  toFormData(
    {'items[]': value},
    {
      append: function (name, part) {
        entries.push([name, String(part)]);
      }
    }
  );
  return entries;
}

// GHSA-hxh7-q3v4-r388: utils.toArray must not trust an unbounded numeric
// `length` on values of top-level keys ending in `[]`.
describe('indexed multipart fields', function () {
  it('unwraps non-enumerable indexes', function () {
    var values = {length: 2};
    Object.defineProperties(values, {
      0: {value: 'first'},
      1: {value: 'second'}
    });

    assert.deepStrictEqual(utils.toArray(values), ['first', 'second']);
    assert.deepStrictEqual(multipartEntries(values), [
      ['items[]', 'first'],
      ['items[]', 'second']
    ]);
  });

  it('unwraps present sparse array values under an array key', function () {
    var values = new Array(4);
    values[1] = 'first';
    values[3] = 'second';

    assert.strictEqual(utils.toArray(values), values);
    assert.deepStrictEqual(multipartEntries(values), [
      ['items[]', 'first'],
      ['items[]', 'second']
    ]);
  });

  it('unwraps prototype-backed indexes without counting duplicates twice', function () {
    var prototype = {};
    Object.defineProperties(prototype, {
      0: {value: 'inherited', configurable: true},
      1: {value: 'second'}
    });
    var values = Object.create(prototype, {
      0: {value: 'first'},
      length: {value: 2, writable: true}
    });

    assert.deepStrictEqual(multipartEntries(values), [
      ['items[]', 'first'],
      ['items[]', 'second']
    ]);

    Object.defineProperty(values, 'length', {value: 3});
    assert.strictEqual(utils.toArray(values), null);
  });

  it('unwraps native array-like values and inherited length accessors', function () {
    assert.deepStrictEqual(utils.toArray(new Uint8Array([1, 2])), [1, 2]);
    assert.deepStrictEqual(
      (function () {
        return utils.toArray(arguments);
      })('first', 'second'),
      ['first', 'second']
    );

    var prototype = {};
    Object.defineProperty(prototype, 'length', {
      get: function () {
        return 2;
      }
    });
    var values = Object.create(prototype, {
      0: {value: 'first'},
      1: {value: 'second'}
    });
    assert.deepStrictEqual(utils.toArray(values), ['first', 'second']);
  });

  it('does not fill an index gap from unrelated fields', function () {
    var values = {0: 'first', length: 2, label: 'x'};

    assert.strictEqual(utils.toArray(values), null);
    assert.deepStrictEqual(multipartEntries(values), [
      ['items[0]', 'first'],
      ['items[length]', '2'],
      ['items[label]', 'x']
    ]);
  });

  it('keeps unrelated fields when indexed values are absent', function () {
    var values = {length: 1, label: 'x'};

    assert.strictEqual(utils.toArray(values), null);
    assert.deepStrictEqual(multipartEntries(values), [
      ['items[length]', '1'],
      ['items[label]', 'x']
    ]);
  });

  it('does not count non-canonical numeric properties or indexes beyond length', function () {
    ['00', '-0', '+0', '1e0', '1', '4294967295'].forEach(function (key) {
      var values = {length: 1};
      values[key] = 'value';
      assert.strictEqual(utils.toArray(values), null, key);
    });
  });

  it('rejects unsupported array lengths without reading indexed values', function () {
    [100000, 4294967296, Number.MAX_SAFE_INTEGER].forEach(function (length) {
      var reads = 0;
      var values = {length: length, label: 'x'};
      Object.defineProperty(values, '0', {
        get: function () {
          reads++;
          return 'first';
        }
      });

      assert.strictEqual(utils.toArray(values), null);
      assert.strictEqual(reads, 0);
    });
  });

  it('does not count indexes injected through a polluted Object.prototype', function () {
    Object.prototype[0] = 'shared';
    try {
      assert.strictEqual(utils.toArray({length: 1}), null);
    } finally {
      delete Object.prototype[0];
    }
  });

  // '-0', '-1' and '+1' are not tokenized as bracket keys by this version's
  // parsePropPath, so only the keys it can parse are exercised here.
  ['01', '1e0', '4294967295', '9007199254740992'].forEach(function (key) {
    it('retains the numeric-looking JSON key ' + key, function () {
      var result = convertFields([['items[' + key + '][name]', 'value']]);
      var expected = {items: {}};
      expected.items[key] = {name: 'value'};

      assert.deepStrictEqual(result, expected);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), expected);
    });
  });

  it('retains mixed indexes even when key count equals array length', function () {
    var result = convertFields([
      ['items[1]', 'second'],
      ['items[01]', 'named']
    ]);
    var expected = {items: {1: 'second', '01': 'named'}};

    assert.deepStrictEqual(result, expected);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), expected);
  });

  it('retains dense indexes together with non-index properties', function () {
    var result = convertFields([
      ['items[0]', 'first'],
      ['items[01]', 'named']
    ]);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), {
      items: {0: 'first', '01': 'named'}
    });
  });

  it('normalizes non-index properties before appending a repeated field', function () {
    var result = convertFields([
      ['items[01]', 'named'],
      ['items', 'next']
    ]);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), {
      items: [{'01': 'named'}, 'next']
    });
  });

  it('keeps canonical dense indexes as arrays', function () {
    var result = convertFields([
      ['items[1]', 'second'],
      ['items[0]', 'first']
    ]);

    assert.deepStrictEqual(result, {items: ['first', 'second']});
  });
});

describe('request input consistency', function () {
  it('keeps sparse field indexes as object keys', function () {
    [100000, 4294967294].forEach(function (index) {
      var result = formDataToJSON(new FormDataMock([['items[' + index + '][name]', 'value']]));
      assert.strictEqual(Array.isArray(result.items), false);
      assert.strictEqual(result.items[index].name, 'value');
      assert.ok(JSON.stringify(result).length < 100);
    });
  });

  it('keeps dense indexes as arrays regardless of insertion order', function () {
    var result = formDataToJSON(
      new FormDataMock([
        ['items[1]', 'second'],
        ['items[0]', 'first']
      ])
    );
    assert.deepStrictEqual(result.items, ['first', 'second']);
  });

  it('handles repeated names after indexed fields without filling missing indexes', function () {
    var result = formDataToJSON(
      new FormDataMock([
        ['items[100000]', 'first'],
        ['items', 'second']
      ])
    );
    assert.strictEqual(Array.isArray(result.items[0]), false);
    assert.strictEqual(result.items[0][100000], 'first');
    assert.ok(JSON.stringify(result).length < 100);
  });

  it('does not stringify a huge sparse index from a JSON FormData body (DoS PoC)', function () {
    var start = Date.now();
    var body = axios.defaults.transformRequest[0].call(
      axios.defaults,
      new FormDataMock([['items[999999999]', 'x']]),
      new AxiosHeaders({'Content-Type': 'application/json'})
    );

    assert.strictEqual(body, '{"items":{"999999999":"x"}}');
    assert.ok(Date.now() - start < 1000, 'formDataToJSON should not expand the declared index');
  });

  it('does not expand array-like objects from their length alone', function () {
    assert.strictEqual(utils.toArray({length: 100000}), null);
    [NaN, Infinity, -1, 1.5].forEach(function (length) {
      assert.strictEqual(utils.toArray({length: length}), null);
    });
    assert.deepStrictEqual(utils.toArray({0: 'first', 1: 'second', length: 2}), [
      'first',
      'second'
    ]);
    assert.deepStrictEqual(utils.toArray('abc'), ['a', 'b', 'c']);
  });

  it('serializes an ordinary length property as a bounded multipart field', function () {
    var entries = [];
    toFormData(
      {'items[]': {length: 100000}},
      {
        append: function (name, value) {
          entries.push([name, String(value)]);
        }
      }
    );
    assert.deepStrictEqual(entries, [['items[length]', '100000']]);
  });

  it('does not allocate an array from a huge declared length (advisory PoC)', function () {
    var start = Date.now();

    assert.strictEqual(utils.toArray({length: 50000000}), null);
    assert.deepStrictEqual(multipartEntries({length: 50000000}), [['items[length]', '50000000']]);
    assert.ok(Date.now() - start < 1000, 'toArray should not iterate the declared length');
  });

  it('serializes a huge declared length as a bounded field through a multipart request', async function () {
    var captured;

    await axios.post('/upload', {'items[]': {length: 50000000}}, {
      headers: {'Content-Type': 'multipart/form-data'},
      env: {
        FormData: function FormDataMock() {
          var entries = [];
          captured = entries;
          this.append = function (name, value) {
            entries.push([name, String(value)]);
          };
        }
      },
      adapter: function (config) {
        return Promise.resolve({data: 'ok', status: 200, statusText: 'OK', headers: {}, config: config});
      }
    });

    assert.deepStrictEqual(captured, [['items[length]', '50000000']]);
  });

  it('serializes a huge declared length as a bounded query parameter (getUri PoC)', function () {
    var start = Date.now();
    var uri = axios.getUri({url: '/resource', params: {'items[]': {length: 50000000}}});

    assert.strictEqual(decodeURIComponent(uri), '/resource?items[length]=50000000');
    assert.ok(Date.now() - start < 1000, 'params serialization should not iterate the declared length');
  });

  it('serializes a huge declared length as a bounded urlencoded body', function () {
    var start = Date.now();
    var body = axios.defaults.transformRequest[0].call(
      axios.defaults,
      {'items[]': {length: 50000000}},
      new AxiosHeaders({'Content-Type': 'application/x-www-form-urlencoded'})
    );

    assert.strictEqual(decodeURIComponent(body), 'items[length]=50000000');
    assert.ok(Date.now() - start < 1000, 'urlencoded serialization should not iterate the declared length');
  });
});
