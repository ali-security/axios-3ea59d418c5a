import combineURLs from '../../../lib/helpers/combineURLs';

describe('helpers::combineURLs', function () {
  it('should combine URLs', function () {
    expect(combineURLs('https://api.github.com', '/users')).toBe('https://api.github.com/users');
  });

  it('should remove duplicate slashes', function () {
    expect(combineURLs('https://api.github.com/', '/users')).toBe('https://api.github.com/users');
  });

  it('should remove multiple trailing slashes from the base URL', function () {
    expect(combineURLs('https://api.github.com///', '/users')).toBe('https://api.github.com/users');
  });

  it('should insert missing slash', function () {
    expect(combineURLs('https://api.github.com', 'users')).toBe('https://api.github.com/users');
  });

  it('should not insert slash when relative url missing/empty', function () {
    expect(combineURLs('https://api.github.com/users', '')).toBe('https://api.github.com/users');
  });

  it('should allow a single slash for relative url', function () {
    expect(combineURLs('https://api.github.com/users', '/')).toBe('https://api.github.com/users/');
  });

  describe('slash-only base URL', function () {
    it('should keep the result on the current origin', function () {
      var bases = ['/', '//', '///'];
      var relativeURLs = [
        'users',
        '/users',
        '//other.example/users',
        '\\\\other.example/users',
        '/\\other.example/users',
        '\\/other.example/users',
        '\t/other.example/users',
        '/\t/other.example/users',
        '\n//other.example/users',
        '\r\n/other.example/users'
      ];

      bases.forEach(function (base) {
        relativeURLs.forEach(function (relativeURL) {
          var combined = combineURLs(base, relativeURL);

          expect(resolveHost(combined)).toBe(resolveHost('/'));
          expect(combined.charAt(0)).toBe('/');
          expect(combined.charAt(1)).not.toBe('/');
        });
      });
    });

    it('should combine with a relative URL as a root path', function () {
      expect(combineURLs('/', 'users')).toBe('/users');
      expect(combineURLs('/', '/users')).toBe('/users');
      expect(combineURLs('//', '//users')).toBe('/users');
      expect(combineURLs('/', '\\\\other.example/users')).toBe('/other.example/users');
      expect(combineURLs('/', '\t/other.example/users')).toBe('/other.example/users');
    });

    it('should leave relative URLs untouched for a base URL with a path', function () {
      expect(combineURLs('/api', '\\users')).toBe('/api/\\users');
      expect(combineURLs('https://api.github.com/', '\t/users')).toBe('https://api.github.com/\t/users');
    });
  });
});
