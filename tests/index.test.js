const test = require('node:test');
const assert = require('node:assert/strict');

const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildHtml, buildOpenCollection, countOpenCollectionRequests, generateDocumentation, parseBlocks, parseBruFile, readCollection, slugify } = require('../src');

test('parseBlocks can parse nested json body blocks', () => {
  const blocks = parseBlocks(`
meta {
  name: demo
}

post {
  url: {{host}}/hello
  body: json
}

body:json {
  {
    "hello": {
      "world": true
    }
  }
}
`);

  assert.equal(blocks.length, 3);
  assert.equal(blocks[2].name, 'body:json');
  assert.match(blocks[2].raw, /"world": true/);
});

test('parseBruFile extracts request metadata', () => {
  const tempFile = path.join(os.tmpdir(), `bruno-to-html-${Date.now()}.bru`);

  fs.writeFileSync(tempFile, `
meta {
  name: ping
  type: http
  seq: 1
}

get {
  url: {{host}}/ping
  body: none
  auth: none
}

headers {
  x-demo: yes
}

vars:pre-request {
  host: https://example.com
}
`, 'utf8');

  const parsed = parseBruFile(tempFile);
  assert.equal(parsed.meta.name, 'ping');
  assert.equal(parsed.method, 'GET');
  assert.equal(parsed.request.url, '{{host}}/ping');
  assert.equal(parsed.headers[0].key, 'x-demo');
  assert.equal(parsed.variables['pre-request'][0].key, 'host');
});

test('buildOpenCollection creates CDN-consumable structure', () => {
  const openCollection = buildOpenCollection({
    name: 'Demo',
    parsed: null,
    items: [{
      kind: 'request',
      name: 'Ping',
      method: 'GET',
      url: 'https://example.com/ping',
      parsed: {
        request: { body: 'none', auth: 'none' },
        headers: [],
        params: {},
        auth: {},
        authDetails: {},
        body: {},
        variables: {},
        scripts: {},
        tests: null,
        assertions: null,
        docs: 'hello'
      }
    }]
  });

  assert.equal(openCollection.opencollection, '1.0.0');
  assert.equal(openCollection.items[0].http.url, 'https://example.com/ping');
  assert.equal(openCollection.items[0].docs.content, 'hello');
  assert.match(openCollection.items[0].id, /^oc-[a-f0-9]{16}$/);
});

test('buildHtml includes local assets and OpenCollection bootstrap', () => {
  const html = buildHtml({
    name: 'Demo',
    parsed: null,
    items: []
  });

  assert.match(html, /href="\.\/docs\.css"/);
  assert.match(html, /src="\.\/docs\.js"/);
  assert.match(html, /new window\.OpenCollection/);
});

test('generateDocumentation writes index.html and local docs assets', () => {
  const inputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-to-html-input-'));
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-to-html-output-'));

  fs.writeFileSync(path.join(inputDir, 'opencollection.yml'), `
opencollection: 1.0.0
info:
  name: Demo Assets
items: []
`, 'utf8');

  const result = generateDocumentation(inputDir, outputDir);
  const html = fs.readFileSync(result.outputFilePath, 'utf8');

  assert.equal(fs.existsSync(path.join(outputDir, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(outputDir, 'docs.css')), true);
  assert.equal(fs.existsSync(path.join(outputDir, 'docs.js')), true);
  assert.match(html, /href="\.\/docs\.css"/);
  assert.match(html, /src="\.\/docs\.js"/);
});

test('slugify converts names into ascii ids', () => {
  assert.equal(slugify('User List'), 'user-list');
  assert.equal(slugify('用户列表'), 'item');
  assert.equal(slugify('  API v2  '), 'api-v2');
});

test('countOpenCollectionRequests counts nested OpenCollection items', () => {
  const total = countOpenCollectionRequests([
    { http: { method: 'GET', url: '/ping' } },
    {
      items: [
        { graphql: { query: '{ hello }' } },
        { items: [{ http: { method: 'POST', url: '/save' } }] }
      ]
    }
  ]);

  assert.equal(total, 3);
});

test('countOpenCollectionRequests supports info.type-only request items', () => {
  const total = countOpenCollectionRequests([
    {
      info: {
        name: 'Health',
        type: 'http'
      }
    },
    {
      items: [
        {
          info: {
            name: 'Users',
            type: 'graphql'
          }
        }
      ]
    }
  ]);

  assert.equal(total, 2);
});

test('readCollection supports opencollection.yml roots', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-to-html-oc-'));
  const openCollectionPath = path.join(tempDir, 'opencollection.yml');

  fs.writeFileSync(openCollectionPath, `
opencollection: 1.0.0
info:
  name: Demo OpenCollection
items:
  - info:
      name: Ping
      type: http
    http:
      method: GET
      url: https://example.com/ping
`, 'utf8');

  const collection = readCollection(tempDir);
  assert.equal(collection.name, 'Demo OpenCollection');
  assert.equal(collection.requestCount, 1);
  assert.equal(collection.openCollection.info.name, 'Demo OpenCollection');
});

test('buildOpenCollection assigns compatible ids for Chinese names in existing OpenCollection roots', () => {
  const openCollection = buildOpenCollection({
    name: 'Demo',
    parsed: null,
    items: [],
    openCollection: {
      opencollection: '1.0.0',
      info: {
        name: '中文集合'
      },
      items: [
        {
          info: {
            name: '用户列表',
            type: 'http'
          },
          http: {
            method: 'GET',
            url: 'https://example.com/users'
          }
        }
      ]
    }
  });

  assert.match(openCollection.items[0].id, /^oc-[a-f0-9]{16}$/);
  assert.equal(openCollection.items[0].info.name, '用户列表');
});

test('readCollection hydrates directory-based non-bundled opencollection items', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-to-html-oc-dir-'));
  const usersDir = path.join(tempDir, 'users');

  fs.mkdirSync(usersDir, { recursive: true });

  fs.writeFileSync(path.join(tempDir, 'opencollection.yml'), `
opencollection: 1.0.0
info:
  name: Demo Directory Collection
bundled: false
`, 'utf8');

  fs.writeFileSync(path.join(usersDir, 'folder.yml'), `
info:
  name: Users
  type: folder
`, 'utf8');

  fs.writeFileSync(path.join(usersDir, 'get-user.yml'), `
info:
  name: Get User
  type: http
http:
  method: GET
  url: https://example.com/users/1
`, 'utf8');

  const collection = readCollection(tempDir);
  assert.equal(collection.requestCount, 1);
  assert.equal(collection.openCollection.items[0].info.name, 'Users');
  assert.equal(collection.openCollection.items[0].items[0].info.name, 'Get User');
});
