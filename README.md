# bruno-to-html

An independent Node.js CLI package that converts a Bruno collection directory into a static HTML documentation site.

## Installation

```bash
npm install -g bruno-to-html
```

## Usage

```bash
bruno-to-html ./bruno ./doc
```

This command writes the generated documentation to `./doc/`, including:

- `index.html`
- `docs.css`
- `docs.js`

## Features

- Independent implementation with no dependency on Bruno project source code
- Supports both Bruno collection roots (`bruno.json`) and OpenCollection roots (`opencollection.yml`)
- Reads `bruno.json`, `collection.bru`, `folder.bru`, request `.bru`, and `opencollection.yml` directly
- Generates static documentation that bundles local OpenCollection docs assets (`./docs.css`, `./docs.js`)
- Supports collection docs, folder docs, request docs, headers, params, auth, body, tests, and scripts

## Scope

This package is designed for documentation generation first. It is not a full Bruno parser yet, so very advanced `.bru` syntax may require additional support later.
