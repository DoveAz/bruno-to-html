const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const yaml = require('js-yaml');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const ASSET_FILES = ['docs.css', 'docs.js'];

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const slugify = (value) => {
  const slug = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug || 'item';
};

const createCompatibleItemId = (name, seed = '') => {
  const hash = crypto
    .createHash('sha1')
    .update(`${seed}:${String(name ?? '')}`)
    .digest('hex')
    .slice(0, 16);

  return `oc-${hash}`;
};

const hydrateOpenCollectionItemsWithIds = (items = [], parentSeed = 'root') => items.map((item, index) => {
  if (!item || typeof item !== 'object') {
    return item;
  }

  const itemName = item.info?.name || item.name || `item-${index}`;
  const itemType = item.info?.type || item.type || (Array.isArray(item.items) ? 'folder' : 'item');
  const itemSeed = `${parentSeed}/${itemType}/${index}/${item.id || item.uid || itemName}`;
  const hydratedItem = {
    ...item,
    id: createCompatibleItemId(itemName, itemSeed)
  };

  if (Array.isArray(item.items)) {
    hydratedItem.items = hydrateOpenCollectionItemsWithIds(item.items, itemSeed);
  }

  return hydratedItem;
});

const dedent = (value) => {
  const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n');
  const nonEmptyLines = lines.filter((line) => line.trim().length);
  const minIndent = nonEmptyLines.length
    ? Math.min(...nonEmptyLines.map((line) => (line.match(/^(\s*)/) || [''])[0].length))
    : 0;

  return lines.map((line) => line.slice(minIndent)).join('\n').trim();
};

const countChar = (line, char) => {
  let total = 0;
  for (const current of line) {
    if (current === char) {
      total += 1;
    }
  }
  return total;
};

const parseKeyValueLines = (raw) => dedent(raw)
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('//'))
  .map((line) => {
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      return null;
    }

    return {
      key: line.slice(0, separatorIndex).trim(),
      value: line.slice(separatorIndex + 1).trim()
    };
  })
  .filter(Boolean);

const parseBlocks = (content) => {
  const lines = String(content ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  const blockStartPattern = /^([a-zA-Z][\w:-]*)\s*([\[{])\s*$/;
  let activeBlock = null;

  for (const line of lines) {
    if (!activeBlock) {
      const match = line.trim().match(blockStartPattern);
      if (!match) {
        continue;
      }

      activeBlock = {
        name: match[1],
        openChar: match[2],
        closeChar: match[2] === '{' ? '}' : ']',
        depth: 1,
        lines: []
      };
      continue;
    }

    const nextDepth = activeBlock.depth + countChar(line, activeBlock.openChar) - countChar(line, activeBlock.closeChar);

    if (nextDepth <= 0 && line.trim() === activeBlock.closeChar) {
      blocks.push({
        name: activeBlock.name,
        raw: activeBlock.lines.join('\n')
      });
      activeBlock = null;
      continue;
    }

    activeBlock.lines.push(line);
    activeBlock.depth = nextDepth;
  }

  return blocks;
};

const parseBruFile = (filePath) => {
  const content = fs.readFileSync(filePath, 'utf8');
  const blocks = parseBlocks(content);
  const parsed = {
    filePath,
    blocks,
    meta: {},
    method: null,
    request: {},
    headers: [],
    params: {},
    auth: {},
    authDetails: {},
    body: {},
    variables: {},
    scripts: {},
    tests: null,
    assertions: null,
    docs: null
  };

  for (const block of blocks) {
    if (block.name === 'meta') {
      const entries = parseKeyValueLines(block.raw);
      for (const entry of entries) {
        parsed.meta[entry.key] = entry.value;
      }
      continue;
    }

    if (HTTP_METHODS.has(block.name)) {
      parsed.method = block.name.toUpperCase();
      const entries = parseKeyValueLines(block.raw);
      for (const entry of entries) {
        parsed.request[entry.key] = entry.value;
      }
      continue;
    }

    if (block.name === 'headers') {
      parsed.headers = parseKeyValueLines(block.raw);
      continue;
    }

    if (block.name.startsWith('params:')) {
      parsed.params[block.name.split(':').slice(1).join(':')] = parseKeyValueLines(block.raw);
      continue;
    }

    if (block.name === 'auth') {
      const entries = parseKeyValueLines(block.raw);
      for (const entry of entries) {
        parsed.auth[entry.key] = entry.value;
      }
      continue;
    }

    if (block.name.startsWith('auth:')) {
      parsed.authDetails[block.name.split(':').slice(1).join(':')] = {
        entries: parseKeyValueLines(block.raw),
        raw: dedent(block.raw)
      };
      continue;
    }

    if (block.name.startsWith('body:')) {
      parsed.body[block.name.split(':').slice(1).join(':')] = dedent(block.raw);
      continue;
    }

    if (block.name.startsWith('vars:')) {
      parsed.variables[block.name.split(':').slice(1).join(':')] = parseKeyValueLines(block.raw);
      continue;
    }

    if (block.name.startsWith('script:')) {
      parsed.scripts[block.name.split(':').slice(1).join(':')] = dedent(block.raw);
      continue;
    }

    if (block.name === 'tests') {
      parsed.tests = dedent(block.raw);
      continue;
    }

    if (block.name === 'assert') {
      parsed.assertions = dedent(block.raw);
      continue;
    }

    if (block.name === 'docs') {
      parsed.docs = dedent(block.raw);
    }
  }

  return parsed;
};

const sortItems = (items) => [...items].sort((left, right) => {
  const leftSeq = Number.parseInt(left.seq ?? left.meta?.seq ?? '999999', 10);
  const rightSeq = Number.parseInt(right.seq ?? right.meta?.seq ?? '999999', 10);

  if (leftSeq !== rightSeq) {
    return leftSeq - rightSeq;
  }

  return String(left.name || '').localeCompare(String(right.name || ''));
});

const isOpenCollectionRequestItem = (item) => {
  if (!item || typeof item !== 'object') {
    return false;
  }

  if (item.http || item.graphql || item.grpc || item.websocket) {
    return true;
  }

  const explicitType = item.info?.type || item.type;
  if (['http', 'graphql', 'grpc', 'websocket'].includes(explicitType)) {
    return true;
  }

  if (item.method && item.url) {
    return true;
  }

  return false;
};

const isOpenCollectionFolderItem = (item) => {
  if (!item || typeof item !== 'object') {
    return false;
  }

  const explicitType = item.info?.type || item.type;
  return explicitType === 'folder' || Array.isArray(item.items);
};

const countOpenCollectionRequests = (items = []) => items.reduce((total, item) => {
  if (!item || typeof item !== 'object') {
    return total;
  }

  if (Array.isArray(item.items)) {
    return total + countOpenCollectionRequests(item.items);
  }

  if (isOpenCollectionRequestItem(item)) {
    return total + 1;
  }

  return total;
}, 0);

const sortOpenCollectionItems = (items = []) => [...items].sort((left, right) => {
  const leftSeq = Number.parseInt(left?.info?.seq ?? left?.seq ?? '999999', 10);
  const rightSeq = Number.parseInt(right?.info?.seq ?? right?.seq ?? '999999', 10);

  if (leftSeq !== rightSeq) {
    return leftSeq - rightSeq;
  }

  const leftName = left?.info?.name || left?.name || '';
  const rightName = right?.info?.name || right?.name || '';
  return String(leftName).localeCompare(String(rightName));
});

const readOpenCollectionNodeFile = (filePath) => {
  const parsed = yaml.load(fs.readFileSync(filePath, 'utf8'));
  return parsed && typeof parsed === 'object' ? parsed : null;
};

const readOpenCollectionDirectoryItems = (directoryPath, { isRoot = false } = {}) => {
  const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
  const items = [];

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);

    if (entry.isDirectory()) {
      const nestedFolder = readOpenCollectionDirectoryAsFolder(entryPath);
      if (nestedFolder) {
        items.push(nestedFolder);
      }
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const extension = path.extname(entry.name).toLowerCase();
    if (extension !== '.yml' && extension !== '.yaml') {
      continue;
    }

    if (isRoot && (entry.name === 'opencollection.yml' || entry.name === 'opencollection.yaml')) {
      continue;
    }

    if (!isRoot && entry.name === 'folder.yml') {
      continue;
    }

    const node = readOpenCollectionNodeFile(entryPath);
    if (!node) {
      continue;
    }

    if (isOpenCollectionRequestItem(node)) {
      items.push(node);
    }
  }

  return sortOpenCollectionItems(items);
};

const readOpenCollectionDirectoryAsFolder = (directoryPath) => {
  const folderYmlPath = path.join(directoryPath, 'folder.yml');
  const folderYamlPath = path.join(directoryPath, 'folder.yaml');
  const folderPath = fs.existsSync(folderYmlPath) ? folderYmlPath : (fs.existsSync(folderYamlPath) ? folderYamlPath : null);
  const nestedItems = readOpenCollectionDirectoryItems(directoryPath, { isRoot: false });

  if (!folderPath && nestedItems.length === 0) {
    return null;
  }

  const folderNode = folderPath
    ? readOpenCollectionNodeFile(folderPath)
    : {
      info: {
        name: path.basename(directoryPath),
        type: 'folder'
      }
    };

  if (!folderNode || typeof folderNode !== 'object') {
    return null;
  }

  folderNode.info = {
    ...(folderNode.info || {}),
    name: folderNode.info?.name || path.basename(directoryPath),
    type: 'folder'
  };
  folderNode.items = nestedItems;

  return folderNode;
};

const readFolder = (absolutePath, collectionRoot) => {
  const entries = fs.readdirSync(absolutePath, { withFileTypes: true });
  const folderBruPath = path.join(absolutePath, 'folder.bru');
  const folderMeta = fs.existsSync(folderBruPath) ? parseBruFile(folderBruPath) : null;
  const items = [];

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'environments') {
      continue;
    }

    const entryPath = path.join(absolutePath, entry.name);
    if (entry.isDirectory()) {
      items.push(readFolder(entryPath, collectionRoot));
      continue;
    }

    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.bru') {
      continue;
    }

    if (entry.name === 'collection.bru' || entry.name === 'folder.bru') {
      continue;
    }

    const parsed = parseBruFile(entryPath);
    const relativePath = path.relative(collectionRoot, entryPath);
    items.push({
      kind: 'request',
      id: slugify(parsed.meta.name || relativePath || entry.name),
      name: parsed.meta.name || path.basename(entry.name, '.bru'),
      type: parsed.meta.type || 'http',
      seq: parsed.meta.seq,
      filePath: entryPath,
      relativePath,
      method: parsed.method || 'GET',
      url: parsed.request.url || '',
      authMode: parsed.request.auth || parsed.auth.mode || 'none',
      bodyMode: parsed.request.body || Object.keys(parsed.body)[0] || 'none',
      parsed
    });
  }

  return {
    kind: 'folder',
    id: slugify(folderMeta?.meta?.name || path.relative(collectionRoot, absolutePath) || absolutePath),
    name: folderMeta?.meta?.name || path.basename(absolutePath),
    seq: folderMeta?.meta?.seq,
    filePath: absolutePath,
    relativePath: path.relative(collectionRoot, absolutePath),
    parsed: folderMeta,
    items: sortItems(items)
  };
};

const readCollection = (inputPath) => {
  const absolutePath = path.resolve(inputPath);
  const brunoJsonPath = path.join(absolutePath, 'bruno.json');
  const openCollectionPath = path.join(absolutePath, 'opencollection.yml');
  const openCollectionYamlPath = path.join(absolutePath, 'opencollection.yaml');

  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isDirectory()) {
    throw new Error(`输入路径不是目录: ${absolutePath}`);
  }

  const resolvedOpenCollectionPath = fs.existsSync(openCollectionPath)
    ? openCollectionPath
    : (fs.existsSync(openCollectionYamlPath) ? openCollectionYamlPath : null);

  if (resolvedOpenCollectionPath) {
    const openCollection = yaml.load(fs.readFileSync(resolvedOpenCollectionPath, 'utf8'));

    if (!openCollection || typeof openCollection !== 'object' || !openCollection.opencollection) {
      throw new Error(`opencollection.yml 不是合法的 OpenCollection 文件: ${resolvedOpenCollectionPath}`);
    }

    const shouldHydrateItemsFromDirectory = openCollection.bundled === false
      && (!Array.isArray(openCollection.items) || openCollection.items.length === 0);

    const hydratedItems = shouldHydrateItemsFromDirectory
      ? readOpenCollectionDirectoryItems(absolutePath, { isRoot: true })
      : (openCollection.items || []);

    return {
      name: openCollection.info?.name || path.basename(absolutePath),
      version: openCollection.opencollection || '1.0.0',
      rootPath: absolutePath,
      parsed: null,
      items: [],
      requestCount: countOpenCollectionRequests(hydratedItems),
      openCollection: {
        ...openCollection,
        items: hydratedItems
      }
    };
  }

  if (!fs.existsSync(brunoJsonPath)) {
    throw new Error(`未找到 bruno.json 或 opencollection.yml/opencollection.yaml，输入路径不是 Bruno/OpenCollection 根目录: ${absolutePath}`);
  }

  const brunoJson = JSON.parse(fs.readFileSync(brunoJsonPath, 'utf8'));
  const collectionBruPath = path.join(absolutePath, 'collection.bru');
  const collectionMeta = fs.existsSync(collectionBruPath) ? parseBruFile(collectionBruPath) : null;
  const rootEntries = fs.readdirSync(absolutePath, { withFileTypes: true });
  const items = [];

  for (const entry of rootEntries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'environments') {
      continue;
    }

    const entryPath = path.join(absolutePath, entry.name);
    if (entry.isDirectory()) {
      items.push(readFolder(entryPath, absolutePath));
      continue;
    }

    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.bru') {
      continue;
    }

    if (entry.name === 'collection.bru' || entry.name === 'folder.bru') {
      continue;
    }

    const parsed = parseBruFile(entryPath);
    const relativePath = path.relative(absolutePath, entryPath);
    items.push({
      kind: 'request',
      id: slugify(parsed.meta.name || relativePath || entry.name),
      name: parsed.meta.name || path.basename(entry.name, '.bru'),
      type: parsed.meta.type || 'http',
      seq: parsed.meta.seq,
      filePath: entryPath,
      relativePath,
      method: parsed.method || 'GET',
      url: parsed.request.url || '',
      authMode: parsed.request.auth || parsed.auth.mode || 'none',
      bodyMode: parsed.request.body || Object.keys(parsed.body)[0] || 'none',
      parsed
    });
  }

  const requestCount = (function count(nodes) {
    return nodes.reduce((total, item) => {
      if (item.kind === 'request') {
        return total + 1;
      }
      return total + count(item.items);
    }, 0);
  })(items);

  return {
    name: brunoJson.name || path.basename(absolutePath),
    version: brunoJson.version || '1',
    rootPath: absolutePath,
    parsed: collectionMeta,
    items: sortItems(items),
    requestCount,
    openCollection: null
  };
};

const toDocNode = (text) => {
  const content = dedent(text);
  if (!content) {
    return undefined;
  }

  return {
    content,
    type: 'text/markdown'
  };
};

const toOcHeaders = (headers = []) => headers.length
  ? headers.map((header) => ({
    name: header.key,
    value: header.value
  }))
  : undefined;

const toOcParams = (params = {}) => {
  const values = Object.entries(params).flatMap(([type, entries]) => entries.map((entry) => ({
    name: entry.key,
    value: entry.value,
    type
  })));

  return values.length ? values : undefined;
};

const parseFileDirective = (value) => {
  const fileMatch = String(value ?? '').match(/@file\(([^)]+)\)/);
  const contentTypeMatch = String(value ?? '').match(/@contentType\(([^)]+)\)/);

  if (!fileMatch) {
    return null;
  }

  return {
    filePath: fileMatch[1],
    contentType: contentTypeMatch ? contentTypeMatch[1] : '',
    selected: true
  };
};

const toOcBody = (parsed) => {
  const mode = parsed.request.body || Object.keys(parsed.body)[0];
  if (!mode || mode === 'none') {
    return undefined;
  }

  if (mode === 'json') {
    return { type: 'json', data: parsed.body.json || '' };
  }

  if (mode === 'text') {
    return { type: 'text', data: parsed.body.text || '' };
  }

  if (mode === 'xml') {
    return { type: 'xml', data: parsed.body.xml || '' };
  }

  if (mode === 'graphql') {
    return {
      query: parsed.body.graphql || '',
      variables: parsed.body['graphql:vars'] || ''
    };
  }

  if (mode === 'formUrlEncoded' || mode === 'form-urlencoded') {
    const entries = parseKeyValueLines(parsed.body['form-urlencoded'] || parsed.body.formUrlEncoded || '');
    return {
      type: 'form-urlencoded',
      data: entries.map((entry) => ({
        name: entry.key,
        value: entry.value
      }))
    };
  }

  if (mode === 'multipartForm' || mode === 'multipart-form') {
    const entries = parseKeyValueLines(parsed.body['multipart-form'] || parsed.body.multipartForm || '');
    return {
      type: 'multipart-form',
      data: entries.map((entry) => {
        const fileDirective = parseFileDirective(entry.value);
        if (fileDirective) {
          return {
            name: entry.key,
            type: 'file',
            value: fileDirective.filePath
          };
        }

        return {
          name: entry.key,
          type: 'text',
          value: entry.value
        };
      })
    };
  }

  if (mode === 'file') {
    const entries = parseKeyValueLines(parsed.body.file || '');
    return {
      type: 'file',
      data: entries
        .map((entry) => parseFileDirective(entry.value))
        .filter(Boolean)
    };
  }

  return undefined;
};

const toOcAuth = (parsed) => {
  const authMode = parsed.request.auth || parsed.auth.mode;
  if (!authMode || authMode === 'none') {
    return undefined;
  }

  if (authMode === 'inherit') {
    return 'inherit';
  }

  const detail = parsed.authDetails[authMode];
  const valueMap = Object.fromEntries((detail?.entries || []).map((entry) => [entry.key, entry.value]));

  switch (authMode) {
    case 'basic':
      return {
        type: 'basic',
        username: valueMap.username || '',
        password: valueMap.password || ''
      };
    case 'bearer':
      return {
        type: 'bearer',
        token: valueMap.token || ''
      };
    case 'digest':
      return {
        type: 'digest',
        username: valueMap.username || '',
        password: valueMap.password || ''
      };
    case 'apikey':
      return {
        type: 'apikey',
        key: valueMap.key || '',
        value: valueMap.value || '',
        placement: valueMap.placement === 'queryparams' ? 'query' : 'header'
      };
    default:
      return undefined;
  }
};

const toOcScripts = (parsed) => {
  const scripts = [];

  if (parsed.scripts['pre-request']) {
    scripts.push({
      type: 'before-request',
      code: parsed.scripts['pre-request']
    });
  }

  if (parsed.scripts['post-response']) {
    scripts.push({
      type: 'after-response',
      code: parsed.scripts['post-response']
    });
  }

  if (parsed.tests) {
    scripts.push({
      type: 'tests',
      code: parsed.tests
    });
  }

  return scripts.length ? scripts : undefined;
};

const toOcVariables = (parsed) => {
  const variables = parsed.variables['pre-request'] || parsed.variables.req || [];
  return variables.length
    ? variables.map((entry) => ({
      name: entry.key,
      value: entry.value
    }))
    : undefined;
};

const toOcAssertions = (parsed) => {
  const content = dedent(parsed.assertions);
  if (!content) {
    return undefined;
  }

  return content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separatorIndex = line.indexOf(':');
      if (separatorIndex === -1) {
        return {
          expression: line,
          operator: 'eq',
          value: ''
        };
      }

      const expression = line.slice(0, separatorIndex).trim();
      const rest = line.slice(separatorIndex + 1).trim();
      const [operator = 'eq', ...valueParts] = rest.split(/\s+/);
      return {
        expression,
        operator,
        value: valueParts.join(' ')
      };
    });
};

const toOcDefaults = (parsed) => {
  if (!parsed) {
    return {};
  }

  const request = {};
  const headers = toOcHeaders(parsed.headers);
  const auth = toOcAuth(parsed);
  const variables = toOcVariables(parsed);
  const scripts = toOcScripts(parsed);

  if (headers) {
    request.headers = headers;
  }
  if (auth) {
    request.auth = auth;
  }
  if (variables) {
    request.variables = variables;
  }
  if (scripts) {
    request.scripts = scripts;
  }

  return {
    request: Object.keys(request).length ? request : undefined,
    docs: toDocNode(parsed.docs)
  };
};

const toOcHttpItem = (request) => {
  const parsed = request.parsed;
  const http = {
    method: request.method,
    url: request.url
  };

  const headers = toOcHeaders(parsed.headers);
  const params = toOcParams(parsed.params);
  const body = toOcBody(parsed);
  const auth = toOcAuth(parsed);

  if (headers) {
    http.headers = headers;
  }
  if (params) {
    http.params = params;
  }
  if (body) {
    http.body = body;
  }
  if (auth) {
    http.auth = auth;
  }

  const runtime = {};
  const scripts = toOcScripts(parsed);
  const variables = toOcVariables(parsed);
  const assertions = toOcAssertions(parsed);

  if (scripts) {
    runtime.scripts = scripts;
  }
  if (variables) {
    runtime.variables = variables;
  }
  if (assertions) {
    runtime.assertions = assertions;
  }

  const item = {
    id: createCompatibleItemId(request.name, request.relativePath || request.filePath || request.name),
    info: {
      name: request.name,
      type: 'http'
    },
    http
  };

  if (request.seq) {
    item.info.seq = Number.parseInt(request.seq, 10);
  }

  if (Object.keys(runtime).length) {
    item.runtime = runtime;
  }

  const docs = toDocNode(parsed.docs);
  if (docs) {
    item.docs = docs;
  }

  return item;
};

const toOcFolder = (folder) => {
  const ocFolder = {
    id: createCompatibleItemId(folder.name, folder.relativePath || folder.filePath || folder.name),
    info: {
      name: folder.name,
      type: 'folder'
    },
    items: folder.items.map((item) => item.kind === 'folder' ? toOcFolder(item) : toOcHttpItem(item))
  };

  if (folder.seq) {
    ocFolder.info.seq = Number.parseInt(folder.seq, 10);
  }

  const defaults = toOcDefaults(folder.parsed);
  if (defaults.request) {
    ocFolder.request = defaults.request;
  }
  if (defaults.docs) {
    ocFolder.docs = defaults.docs;
  }

  return ocFolder;
};

const buildOpenCollection = (collection) => {
  if (collection.openCollection) {
    const extensions = {
      ...(collection.openCollection.extensions || {}),
      bruno: {
        ...((collection.openCollection.extensions || {}).bruno || {}),
        exportedAt: new Date().toISOString(),
        exportedUsing: 'bruno-to-html'
      }
    };

    return {
      ...collection.openCollection,
      items: hydrateOpenCollectionItemsWithIds(collection.openCollection.items || []),
      bundled: true,
      extensions
    };
  }

  const openCollection = {
    opencollection: '1.0.0',
    info: {
      name: collection.name
    },
    items: collection.items.map((item) => item.kind === 'folder' ? toOcFolder(item) : toOcHttpItem(item)),
    bundled: true,
    extensions: {
      bruno: {
        exportedAt: new Date().toISOString(),
        exportedUsing: 'bruno-to-html'
      }
    }
  };

  const defaults = toOcDefaults(collection.parsed);
  if (defaults.request) {
    openCollection.request = defaults.request;
  }
  if (defaults.docs) {
    openCollection.docs = defaults.docs;
  }

  return openCollection;
};

const buildHtml = (collection, options = {}) => {
  const openCollection = buildOpenCollection(collection);
  const escapedData = JSON.stringify(openCollection)
    .replace(/</g, '\\u003c')
    .replace(/<\//g, '<\\/');
  const theme = options.theme || 'light';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(collection.name)} - API Documentation</title>
  <style>
    body { margin: 0; padding: 0; }
    #opencollection-container { width: 100vw; height: 100vh; }
  </style>
  <link rel="stylesheet" href="./docs.css">
  <script src="./docs.js"></script>
</head>
<body>
  <div id="opencollection-container"></div>
  <script>
    const collectionData = ${escapedData};
    new window.OpenCollection({
      target: document.getElementById('opencollection-container'),
      opencollection: collectionData,
      theme: ${JSON.stringify(theme)}
    });
  </script>
</body>
</html>`;
};

const copyDocAssets = (outputDir) => {
  for (const fileName of ASSET_FILES) {
    const sourcePath = path.join(ASSETS_DIR, fileName);
    const targetPath = path.join(outputDir, fileName);

    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing documentation asset: ${sourcePath}`);
    }

    fs.copyFileSync(sourcePath, targetPath);
  }
};

const generateDocumentation = (inputPath, outputDir, options = {}) => {
  const collection = readCollection(inputPath);
  const html = buildHtml(collection, options);
  const absoluteOutputDir = path.resolve(outputDir);
  const outputFilePath = path.join(absoluteOutputDir, 'index.html');

  fs.mkdirSync(absoluteOutputDir, { recursive: true });
  fs.writeFileSync(outputFilePath, html, 'utf8');
  copyDocAssets(absoluteOutputDir);

  return {
    outputFilePath,
    collectionName: collection.name,
    requestCount: collection.requestCount
  };
};

module.exports = {
  ASSETS_DIR,
  buildHtml,
  buildOpenCollection,
  countOpenCollectionRequests,
  generateDocumentation,
  parseBlocks,
  parseBruFile,
  readCollection,
  slugify
};
