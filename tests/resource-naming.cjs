const assert = require('assert');
const fs = require('fs');
const path = require('path');
const naming = require('../static/js/resource-naming.js');

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'resource-naming-cases.json'), 'utf8')).build;
assert(cases.length >= 10);
for (const item of cases) {
    const actual = naming.build({title: item.title, ext: item.ext, date: item.date, index: item.index, total: item.total});
    assert.strictEqual(actual, item.expected, item.name);
}
const names = naming.batch('工程', ['png', 'png', 'mp4'], [2026, 11, 20, 15, 30, 45]);
assert.deepStrictEqual(names, ['工程20261120153045.png', '工程20261120153045_02.png', '工程20261120153045_03.mp4']);
assert.strictEqual(naming.extensionOf('/assets/output/a.JPEG?rev=1'), 'jpg');
assert.strictEqual(naming.extensionOf('blob', 'image/webp'), 'webp');
console.log('resource-naming ok');
