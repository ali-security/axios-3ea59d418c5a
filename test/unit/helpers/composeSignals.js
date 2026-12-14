import assert from 'assert';
import composeSignals from '../../../lib/helpers/composeSignals.js';

describe('helpers::composeSignals', () => {
  before(function () {
    if (typeof AbortController !== 'function') {
      this.skip();
    }
  });

  it('should abort when any of the signals abort', () => {
    let called;

    const controllerA = new AbortController();
    const controllerB = new AbortController();

    const signal = composeSignals([controllerA.signal, controllerB.signal]);

    signal.addEventListener('abort', () => {
      called = true;
    });

    controllerA.abort(new Error('test'));

    assert.ok(called);
  });

  it('should abort on timeout', async () => {
    const signal = composeSignals([], 100);

    await new Promise(resolve => {
      signal.addEventListener('abort', resolve);
    });

    assert.match(String(signal.reason), /timeout 100 of ms exceeded/);
  });

  it('should return undefined if signals and timeout are not provided', async () => {
    const signal = composeSignals([]);

    assert.strictEqual(signal, undefined);
  });

  it('ignores a shared unsubscribe member during signal cleanup', async function () {
    var controller = new AbortController();
    var calls = 0;
    Object.defineProperty(Object.prototype, 'unsubscribe', {
      configurable: true,
      writable: true,
      value: function () {
        calls++;
      },
    });
    try {
      var signal = composeSignals([controller.signal]);
      signal.unsubscribe();
      await new Promise(function (resolve) {
        setImmediate(resolve);
      });
      assert.strictEqual(calls, 0);
      controller.abort();
      assert.strictEqual(signal.aborted, false);
    } finally {
      delete Object.prototype.unsubscribe;
    }
  });

  it('retains an explicitly supplied signal cleanup method', async function () {
    var controller = new AbortController();
    var calls = 0;
    controller.signal.unsubscribe = function (listener) {
      calls++;
      this.removeEventListener('abort', listener);
    };
    var signal = composeSignals([controller.signal]);
    signal.unsubscribe();
    signal.unsubscribe();
    await new Promise(function (resolve) {
      setImmediate(resolve);
    });
    assert.strictEqual(calls, 1);
  });

  it('does not crash on a non-callable polluted unsubscribe member', async function () {
    var controller = new AbortController();
    Object.defineProperty(Object.prototype, 'unsubscribe', {
      configurable: true,
      writable: true,
      value: 'polluted',
    });
    try {
      var signal = composeSignals([controller.signal]);
      assert.doesNotThrow(function () {
        controller.abort();
      });
      await new Promise(function (resolve) {
        setImmediate(resolve);
      });
      assert.strictEqual(signal.aborted, true);
    } finally {
      delete Object.prototype.unsubscribe;
    }
  });
});
