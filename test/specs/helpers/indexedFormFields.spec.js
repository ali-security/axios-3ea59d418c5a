import utils from '../../../lib/utils';
import defaults from '../../../lib/defaults';
import AxiosHeaders from '../../../lib/core/AxiosHeaders';
import toFormData from '../../../lib/helpers/toFormData';
import formDataToJSON from '../../../lib/helpers/formDataToJSON';

// GHSA-hxh7-q3v4-r388: values of keys ending in `[]` must not be expanded
// from an unbounded declared `length`.
describe('indexed multipart fields', function () {
  it('serializes a huge declared length under an array key as a bounded field', function () {
    const form = toFormData({'items[]': {length: 50000000}}, new FormData());

    expect(Array.from(form.keys())).toEqual(['items[length]']);
    expect(form.get('items[length]')).toEqual('50000000');
    expect(form.has('items[]')).toBe(false);
  });

  it('unwraps native FileList values through direct and default multipart serialization', function () {
    let transfer;

    try {
      transfer = new DataTransfer();
      transfer.items.add(new File(['one'], 'first.txt', {type: 'text/plain'}));
      transfer.items.add(new File(['two!'], 'second.txt', {type: 'text/plain'}));
    } catch (e) {
      pending('Populating a FileList requires DataTransfer and File constructors');
      return;
    }

    const files = transfer.files;

    expect(utils.toArray(files)).toEqual([files[0], files[1]]);

    const form = toFormData({attachments: files}, new FormData());
    const attachments = form.getAll('attachments[]');

    expect(attachments.length).toBe(2);
    expect(attachments[0].name).toBe('first.txt');
    expect(attachments[0].size).toBe(3);
    expect(attachments[1].name).toBe('second.txt');
    expect(attachments[1].size).toBe(4);

    const transformed = defaults.transformRequest[0].call(
      {env: {FormData: FormData}},
      files,
      new AxiosHeaders()
    );
    const uploads = transformed.getAll('files[]');

    expect(uploads.length).toBe(2);
    expect(uploads[0].name).toBe('first.txt');
    expect(uploads[1].name).toBe('second.txt');
  });

  it('keeps unrelated fields instead of treating them as indexes', function () {
    const form = toFormData({'items[]': {length: 1, label: 'x'}}, new FormData());

    expect(form.get('items[length]')).toBe('1');
    expect(form.get('items[label]')).toBe('x');
    expect(form.has('items[]')).toBe(false);
  });

  it('preserves noncanonical numeric JSON keys', function () {
    const form = new FormData();

    form.append('items[1]', 'second');
    form.append('items[01]', 'named');
    form.append('large[4294967295]', 'value');

    expect(JSON.parse(JSON.stringify(formDataToJSON(form)))).toEqual({
      items: {1: 'second', '01': 'named'},
      large: {'4294967295': 'value'}
    });
  });
});
