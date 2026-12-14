'use strict';

import utils from '../utils.js';
import AxiosError from '../core/AxiosError.js';

// Match numeric array reads without scanning unoccupied slots or metadata.
function arrayIndexes(array) {
  const length = array.length;
  const indexes = Object.create(null);
  const keys = [];
  let source = array;
  let fast = array;
  while (source) {
    const names = Object.getOwnPropertyNames(source);
    for (let i = 0; i < names.length; i++) {
      const key = names[i];
      const index = +key;
      if (index >= 0 && index < length && Math.floor(index) === index &&
        String(index) === key && !indexes[key]) {
        indexes[key] = true;
        keys.push(key);
      }
    }
    source = Object.getPrototypeOf(source);
    // Detect unusual cyclic prototype chains with constant memory.
    fast = fast && Object.getPrototypeOf(fast);
    fast = fast && Object.getPrototypeOf(fast);
    if (source && source === fast) {
      throw new AxiosError('Circular prototype chain in params', AxiosError.ERR_BAD_OPTION_VALUE);
    }
  }
  return keys.sort(function(a, b) { return a - b; });
}

/**
 * Ensure the params object can be deep-copied by mergeConfig and serialized by
 * buildURL without unbounded recursion. Throws an AxiosError with code
 * ERR_BAD_OPTION_VALUE when params are nested deeper than 100 levels or
 * contain a circular reference.
 *
 * @param {*} params The params value from a request config
 *
 * @returns {void}
 */
export default function assertParamsDepth(params) {
  if (!utils.isObject(params)) return;
  const pending = [{ value: params, depth: 0, complete: false }];
  const ancestors = [];
  let visited = null;
  if (typeof WeakMap === 'function') {
    visited = new WeakMap();
  } else if (typeof Map === 'function') {
    visited = new Map();
  }
  // Older runtimes can only compare immutable object identities by scanning.
  // Keep that scan bounded; recently completed subgraphs avoid repeated work,
  // while evicted shared subgraphs may be visited again.
  const cacheSize = 128;
  const visitedValues = [];
  const visitedDepths = [];
  let nextCacheIndex = 0;
  while (pending.length) {
    const entry = pending.pop();
    const value = entry.value;
    let index;
    if (entry.complete) {
      ancestors.pop();
      if (visited) {
        visited.set(value, entry.depth);
      } else {
        index = visitedValues.indexOf(value);
        if (index === -1) {
          index = nextCacheIndex;
          nextCacheIndex = (nextCacheIndex + 1) % cacheSize;
        }
        visitedValues[index] = value;
        visitedDepths[index] = entry.depth;
      }
      continue;
    }
    // The serializer enumerates any object at its root, then recursively
    // visits only plain objects and arrays below that root.
    if (entry.depth === 0 ? !utils.isObject(value) :
      !utils.isPlainObject(value) && !utils.isArray(value)) {
      continue;
    }
    if (entry.depth > 100) {
      throw new AxiosError('params exceed the maximum depth of 100', AxiosError.ERR_BAD_OPTION_VALUE);
    }
    // The depth cap bounds this ancestry scan independently of params width.
    if (ancestors.indexOf(value) !== -1) {
      throw new AxiosError('Circular reference detected in params', AxiosError.ERR_BAD_OPTION_VALUE);
    }
    if (visited) {
      if (visited.has(value) && visited.get(value) >= entry.depth) continue;
    } else {
      index = visitedValues.indexOf(value);
      if (index !== -1 && visitedDepths[index] >= entry.depth) continue;
    }
    ancestors.push(value);
    pending.push({ value: value, depth: entry.depth, complete: true });
    const keys = utils.isArray(value) ? arrayIndexes(value) : Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
        pending.push({ value: value[key], depth: entry.depth + 1, complete: false });
      }
    }
  }
}
