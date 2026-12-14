import platform from "../platform/index.js";
import utils from "../utils.js";
import AxiosError from "../core/AxiosError.js";
import composeSignals from "../helpers/composeSignals.js";
import {trackStream} from "../helpers/trackStream.js";
import AxiosHeaders from "../core/AxiosHeaders.js";
import {progressEventReducer, progressEventDecorator, asyncDecorator} from "../helpers/progressEventReducer.js";
import resolveConfig from "../helpers/resolveConfig.js";
import settle from "../core/settle.js";
import { toByteStringHeaderObject } from "../helpers/sanitizeHeaderValue.js";
import estimateDataURLDecodedBytes from '../helpers/estimateDataURLDecodedBytes.js';

const isFetchSupported = typeof fetch === 'function' && typeof Request === 'function' && typeof Response === 'function';
const isReadableStreamSupported = isFetchSupported && typeof ReadableStream === 'function';

// used only inside the fetch adapter
const encodeText = isFetchSupported && (typeof TextEncoder === 'function' ?
    ((encoder) => (str) => encoder.encode(str))(new TextEncoder()) :
    async (str) => new Uint8Array(await new Response(str).arrayBuffer())
);

const test = (fn, ...args) => {
  try {
    return !!fn(...args);
  } catch (e) {
    return false
  }
}

const supportsRequestStream = isReadableStreamSupported && test(() => {
  let duplexAccessed = false;

  const hasContentType = new Request(platform.origin, {
    body: new ReadableStream(),
    method: 'POST',
    get duplex() {
      duplexAccessed = true;
      return 'half';
    },
  }).headers.has('Content-Type');

  return duplexAccessed && !hasContentType;
});

const DEFAULT_CHUNK_SIZE = 64 * 1024;

const DEFAULT_REQUEST_OPTIONS = {
  cache: 'default',
  redirect: 'follow',
  referrer: 'about:client',
  referrerPolicy: '',
  mode: 'cors',
  integrity: '',
  keepalive: false,
  priority: 'auto',
  window: null
};

// undici-specific init member selecting the dispatcher a request is sent with;
// undici shares its global dispatcher across copies under this symbol.
const UNDICI_GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

// Request init members whose value can be resolved through Object.prototype
// when an init does not own them.
const REQUEST_INIT_MEMBERS = Object.keys(DEFAULT_REQUEST_OPTIONS).concat(
  ['method', 'headers', 'body', 'signal', 'credentials', 'duplex', 'dispatcher']
);

/**
 * Request implementations (e.g. undici) convert the init into an ordinary
 * dictionary object and drop undefined members, so an option left unset would
 * still be read through a polluted Object.prototype. Pin such options to the
 * given fallbacks as own values. Only options actually reachable through
 * Object.prototype are pinned, so runtimes that reject some init members are
 * unaffected in a clean environment.
 *
 * @param {Object} init A null-prototype Request init
 * @param {Object} fallbacks The values to pin
 *
 * @returns {Object} The init
 */
const pinRequestInit = (init, fallbacks) => {
  utils.forEach(fallbacks, (value, key) => {
    if (init[key] === undefined && key in Object.prototype) {
      init[key] = value;
    }
  });

  return init;
};

const supportsResponseStream = isReadableStreamSupported &&
  test(() => utils.isReadableStream(new Response('').body));


const resolvers = {
  stream: supportsResponseStream && ((res) => res.body)
};

isFetchSupported && (((res) => {
  ['text', 'arrayBuffer', 'blob', 'formData', 'stream'].forEach(type => {
    !resolvers[type] && (resolvers[type] = utils.isFunction(res[type]) ? (res) => res[type]() :
      (_, config) => {
        throw new AxiosError(`Response type '${type}' is not supported`, AxiosError.ERR_NOT_SUPPORT, config);
      })
  });
})(new Response));

const getBodyLength = async (body) => {
  if (body == null) {
    return 0;
  }

  if(utils.isBlob(body)) {
    return body.size;
  }

  if(utils.isSpecCompliantForm(body)) {
    const _request = new Request(platform.origin, {
      method: 'POST',
      body,
    });
    return (await _request.arrayBuffer()).byteLength;
  }

  if(utils.isArrayBufferView(body) || utils.isArrayBuffer(body)) {
    return body.byteLength;
  }

  if(utils.isURLSearchParams(body)) {
    body = body + '';
  }

  if(utils.isString(body)) {
    return (await encodeText(body)).byteLength;
  }
}

const resolveBodyLength = async (headers, body) => {
  const length = utils.toFiniteNumber(headers.getContentLength());

  return length == null ? getBodyLength(body) : length;
}

export default isFetchSupported && (async (config) => {
  let {
    url,
    method,
    data,
    signal,
    cancelToken,
    timeout,
    onDownloadProgress,
    onUploadProgress,
    responseType,
    headers,
    withCredentials = 'same-origin',
    fetchOptions
  } = resolveConfig(config);

  responseType = responseType ? (responseType + '').toLowerCase() : 'text';

  let composedSignal = composeSignals([signal, cancelToken && cancelToken.toAbortSignal()], timeout);

  let request;

  const unsubscribe = composedSignal && composedSignal.unsubscribe && (() => {
      composedSignal.unsubscribe();
  });

  let requestContentLength;

  // Read the limit pollution-safely so a value injected onto Object.prototype
  // can neither disable nor tighten the configured upload cap.
  const maxBodyLength = utils.getSafeProp(config, 'maxBodyLength');
  const hasMaxBodyLength = utils.isNumber(maxBodyLength) && maxBodyLength > -1;
  const maxContentLength = utils.getSafeProp(config, 'maxContentLength');
  const hasMaxContentLength = utils.isNumber(maxContentLength) && maxContentLength > -1;

  const maxContentLengthError = () =>
    new AxiosError(
      'maxContentLength size of ' + maxContentLength + ' exceeded',
      AxiosError.ERR_BAD_RESPONSE,
      config,
      request
    );

  // AxiosError we raise while the request body is being streamed. Captured
  // by identity so the catch block can surface it directly, regardless of
  // how the runtime wraps the resulting fetch rejection (undici exposes it
  // as `err.cause`; some browsers drop the original error entirely).
  let pendingBodyError = null;

  const maxBodyLengthError = () =>
    new AxiosError(
      'Request body larger than maxBodyLength limit',
      AxiosError.ERR_BAD_REQUEST,
      config,
      request
    );

  try {
    // Enforce maxContentLength for data: URLs up-front so we never materialize
    // an oversized payload. The HTTP adapter applies the same check (see http.js
    // "if (protocol === 'data:')" branch).
    if (hasMaxContentLength && typeof url === 'string' && url.startsWith('data:')) {
      const estimated = estimateDataURLDecodedBytes(url);
      if (estimated > maxContentLength) {
        throw maxContentLengthError();
      }
    }

    // Enforce maxBodyLength against known-size bodies before dispatch using
    // the body's *actual* size — never a caller-declared Content-Length,
    // which could under-report to slip an oversized body past the check.
    // Unknown-size streams return undefined here and are counted per-chunk
    // below as fetch consumes them.
    if (hasMaxBodyLength && method !== 'get' && method !== 'head') {
      const outboundLength = await getBodyLength(data);
      if (typeof outboundLength === 'number' && isFinite(outboundLength)) {
        requestContentLength = outboundLength;
        if (outboundLength > maxBodyLength) {
          throw maxBodyLengthError();
        }
      }
    }

    // A streamed body under maxBodyLength must be counted as fetch consumes
    // it; its size is never trusted from a caller-declared Content-Length.
    const mustEnforceStreamBody =
      hasMaxBodyLength && (utils.isReadableStream(data) || utils.isStream(data));

    const trackRequestStream = (stream, onProgress, flush) =>
      trackStream(
        stream,
        DEFAULT_CHUNK_SIZE,
        (loadedBytes) => {
          if (hasMaxBodyLength && loadedBytes > maxBodyLength) {
            throw (pendingBodyError = maxBodyLengthError());
          }
          onProgress && onProgress(loadedBytes);
        },
        flush
      );

    if (
      supportsRequestStream &&
      method !== 'get' &&
      method !== 'head' &&
      (onUploadProgress || mustEnforceStreamBody)
    ) {
      requestContentLength =
        requestContentLength == null ? await resolveBodyLength(headers, data) : requestContentLength;

      // A declared length of 0 is only trusted to skip the wrap when we are
      // not enforcing a stream limit (which must not rely on that header).
      if (requestContentLength !== 0 || mustEnforceStreamBody) {
        // Only used to derive the body stream and its Content-Type, so headers
        // reachable through a polluted Object.prototype are pinned empty.
        let _request = new Request(url, pinRequestInit(Object.assign(Object.create(null), {
          method: 'POST',
          body: data,
          duplex: "half"
        }), Object.assign({headers: {}, signal: null}, DEFAULT_REQUEST_OPTIONS)));

        let contentTypeHeader;

        if (utils.isFormData(data) && (contentTypeHeader = _request.headers.get('content-type'))) {
          headers.setContentType(contentTypeHeader)
        }

        if (_request.body) {
          const [onProgress, flush] = (onUploadProgress && progressEventDecorator(
            requestContentLength,
            progressEventReducer(asyncDecorator(onUploadProgress))
          )) || [];

          data = trackRequestStream(_request.body, onProgress, flush);
        }
      }
    } else if (
      mustEnforceStreamBody &&
      !supportsRequestStream &&
      method !== 'get' &&
      method !== 'head'
    ) {
      throw new AxiosError(
        'Stream request bodies are not supported by the current fetch implementation',
        AxiosError.ERR_NOT_SUPPORT,
        config,
        request
      );
    }

    if (!utils.isString(withCredentials)) {
      withCredentials = withCredentials ? 'include' : 'omit';
    }

    // Cloudflare Workers throws when credentials are defined
    // see https://github.com/cloudflare/workerd/issues/902
    const isCredentialsSupported = "credentials" in Request.prototype;

    // Null-prototype init so Request options (cache, redirect, mode, ...)
    // injected onto a polluted Object.prototype cannot be inherited by the
    // Request constructor.
    const resolvedOptions = Object.assign(Object.create(null), fetchOptions, {
      signal: composedSignal,
      method: method.toUpperCase(),
      headers: toByteStringHeaderObject(headers.normalize()),
      body: data,
      duplex: "half",
      credentials: isCredentialsSupported ? withCredentials : undefined
    });

    // Pin options left unset to their spec defaults (see pinRequestInit), and
    // an unset undici dispatcher to the global one it would otherwise use.
    pinRequestInit(resolvedOptions, DEFAULT_REQUEST_OPTIONS);
    pinRequestInit(resolvedOptions, {
      dispatcher: utils.getSafeProp(utils.global, UNDICI_GLOBAL_DISPATCHER) || null
    });

    if (resolvedOptions.signal === undefined) {
      resolvedOptions.signal = null;
    }

    if (resolvedOptions.body === undefined) {
      resolvedOptions.body = null;
    }

    request = new Request(url, resolvedOptions);

    // fetch(request) runs the Request constructor again over its init, which
    // undici reads through Object.prototype when it is omitted, so polluted
    // members would override the method, headers, body, redirect mode, ...
    // resolved on `request`. When any such member is reachable through
    // Object.prototype, re-assert the resolved options as an explicit
    // null-prototype init; the body stays on `request` itself.
    const fetchInit = REQUEST_INIT_MEMBERS.some((key) => key in Object.prototype) ?
      Object.assign(Object.create(null), resolvedOptions, {
        headers: request.headers,
        body: null
      }) : undefined;

    let response = await (fetchInit ? fetch(request, fetchInit) : fetch(request));

    // Cheap pre-check: if the server honestly declares a content-length that
    // already exceeds the cap, reject before we start streaming.
    if (hasMaxContentLength) {
      const declaredLength = utils.toFiniteNumber(response.headers.get('content-length'));
      if (declaredLength != null && declaredLength > maxContentLength) {
        throw maxContentLengthError();
      }
    }

    const isStreamResponse = supportsResponseStream && (responseType === 'stream' || responseType === 'response');

    if (
      supportsResponseStream &&
      response.body &&
      (onDownloadProgress || hasMaxContentLength || (isStreamResponse && unsubscribe))
    ) {
      const options = {};

      ['status', 'statusText', 'headers'].forEach(prop => {
        options[prop] = response[prop];
      });

      const responseContentLength = utils.toFiniteNumber(response.headers.get('content-length'));

      const [onProgress, flush] = onDownloadProgress && progressEventDecorator(
        responseContentLength,
        progressEventReducer(asyncDecorator(onDownloadProgress), true)
      ) || [];

      // Count the bytes actually received (the declared content-length may be
      // absent or dishonest) and abort the stream once the cap is exceeded.
      const onChunkProgress = (loadedBytes) => {
        if (hasMaxContentLength && loadedBytes > maxContentLength) {
          throw maxContentLengthError();
        }
        onProgress && onProgress(loadedBytes);
      };

      response = new Response(
        trackStream(response.body, DEFAULT_CHUNK_SIZE, onChunkProgress, () => {
          flush && flush();
          unsubscribe && unsubscribe();
        }),
        options
      );
    }

    responseType = responseType || 'text';

    let responseData = await resolvers[utils.findKey(resolvers, responseType) || 'text'](response, config);

    // Fallback enforcement for environments without ReadableStream support
    // (legacy runtimes). Detect materialized size from typed output; skip
    // streams/Response passthrough since the user will read those themselves.
    if (hasMaxContentLength && !supportsResponseStream && !isStreamResponse) {
      let materializedSize;
      if (responseData != null) {
        if (typeof responseData.byteLength === 'number') {
          materializedSize = responseData.byteLength;
        } else if (typeof responseData.size === 'number') {
          materializedSize = responseData.size;
        } else if (typeof responseData === 'string') {
          materializedSize =
            typeof TextEncoder === 'function'
              ? new TextEncoder().encode(responseData).byteLength
              : responseData.length;
        }
      }
      if (typeof materializedSize === 'number' && materializedSize > maxContentLength) {
        throw maxContentLengthError();
      }
    }

    !isStreamResponse && unsubscribe && unsubscribe();

    return await new Promise((resolve, reject) => {
      settle(resolve, reject, {
        data: responseData,
        headers: AxiosHeaders.from(response.headers),
        status: response.status,
        statusText: response.statusText,
        config,
        request
      })
    })
  } catch (err) {
    unsubscribe && unsubscribe();

    // Surface a maxBodyLength violation we raised while the request body was
    // being streamed. Matching by identity (rather than reading
    // `err.cause.isAxiosError`) keeps the error deterministic across runtimes
    // and avoids both prototype-pollution reads and mis-attributing a foreign
    // AxiosError that merely happened to land in `err.cause`.
    if (pendingBodyError) {
      request && !pendingBodyError.request && (pendingBodyError.request = request);
      throw pendingBodyError;
    }

    if (err && err.name === 'TypeError' && /fetch/i.test(err.message)) {
      throw Object.assign(
        new AxiosError('Network Error', AxiosError.ERR_NETWORK, config, request),
        {
          cause: err.cause || err
        }
      )
    }

    throw AxiosError.from(err, err && err.code, config, request);
  }
});


