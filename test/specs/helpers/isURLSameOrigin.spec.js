import isURLSameOrigin from '../../../lib/helpers/isURLSameOrigin';
import resolveConfig from '../../../lib/helpers/resolveConfig';

describe('helpers::isURLSameOrigin', function () {
  it('should detect same origin', function () {
    expect(isURLSameOrigin(window.location.href)).toEqual(true);
  });

  it('should detect different origin', function () {
    expect(isURLSameOrigin('https://github.com/axios/axios')).toEqual(false);
  });

  describe('document base URL resolution', function () {
    it('checks relative destinations against the current document base', function () {
      var base = document.createElement('base');
      base.href = 'https://other.example.invalid/nested/';
      document.head.insertBefore(base, document.head.firstChild);
      document.cookie = 'request-consistency=example; path=/';
      try {
        expect(isURLSameOrigin('resource')).toBe(false);
        expect(isURLSameOrigin('/resource')).toBe(false);
        expect(isURLSameOrigin(window.location.href)).toBe(true);
        var config = {
          url: 'resource',
          xsrfCookieName: 'request-consistency',
          xsrfHeaderName: 'X-Example'
        };
        expect(resolveConfig(config).headers.get('X-Example')).toBeUndefined();
        config.withXSRFToken = true;
        expect(resolveConfig(config).headers.get('X-Example')).toBe('example');
        delete config.withXSRFToken;
        base.href = window.location.href;
        expect(resolveConfig(config).headers.get('X-Example')).toBe('example');
      } finally {
        base.parentNode.removeChild(base);
        document.cookie = 'request-consistency=; max-age=0; path=/';
      }
    });
  });
});
