// Runs the real app.js on a stand-in page (D17), so a test can press the buttons the treasurer presses.
// The stand-in keeps what app.js uses: it reads the HTML that a screen writes into #app-root, finds
// elements by #id, [data-x], [data-x="v"], tag[data-x="v"] and .class, and passes clicks, changes and
// file picks to the listeners. A disabled button does not click, as in a browser.
// Storage is tests/helpers/fake-indexeddb.mjs. Opening a page again on the same storage is a reload.
// The network is off: fetch serves the app's own fonts and sample files from disk and throws on
// every other address.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFakeIndexedDB } from './fake-indexeddb.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let pageCounter = 0;

function unescapeHtml(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function camel(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function matches(el, selector) {
  const sel = selector.trim();
  let m;
  if ((m = sel.match(/^#([\w-]+)$/))) return el.id === m[1];
  if ((m = sel.match(/^\.([\w-]+)$/))) return el.classes.has(m[1]);
  if ((m = sel.match(/^([a-z]+)?\[([\w-]+)(?:="([^"]*)")?\]$/i))) {
    if (m[1] && el.tagName !== m[1].toLowerCase()) return false;
    if (!(m[2] in el.attrs)) return false;
    return m[3] === undefined || el.attrs[m[2]] === m[3];
  }
  throw new Error(`The stand-in page does not know the selector ${selector}`);
}

function makeElement(tagName, attrs, page) {
  const listeners = new Map();
  const el = {
    tagName,
    attrs,
    id: attrs.id || '',
    classes: new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)),
    dataset: {},
    value: attrs.value !== undefined ? attrs.value : '',
    checked: 'checked' in attrs,
    disabled: 'disabled' in attrs,
    hidden: 'hidden' in attrs,
    files: null,
    textContent: '',
    removed: false,
    classList: { toggle() {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    /** Runs the listeners and waits for the async ones, so a test can look at the result. */
    async dispatch(type, target = el) {
      const event = { type, target, preventDefault() {} };
      const results = (listeners.get(type) || []).map((fn) => fn(event));
      await Promise.all(results);
    },
    closest(selector) {
      return matches(el, selector) ? el : null;
    },
    remove() {
      el.removed = true;
    },
    scrollIntoView() {},
    click() {
      return el.disabled || el.removed ? Promise.resolve() : el.dispatch('click');
    },
  };
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith('data-')) el.dataset[camel(name.slice(5))] = value;
  }
  page.elementCount += 1;
  return el;
}

function parseElements(html, page) {
  const elements = [];
  const selects = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s[^<>]*)?)>/g;
  const attrRe = /([a-zA-Z_:][-\w:.]*)(?:\s*=\s*"([^"]*)")?/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[2].toLowerCase();
    if (m[1]) {
      if (tag === 'select') selects.pop();
      continue;
    }
    const attrs = {};
    let a;
    attrRe.lastIndex = 0;
    while ((a = attrRe.exec(m[3]))) attrs[a[1]] = a[2] === undefined ? '' : unescapeHtml(a[2]);
    if (tag === 'option') {
      const select = selects[selects.length - 1];
      if (select) {
        if (!select.hasOption) {
          select.hasOption = true;
          select.value = attrs.value ?? '';
        }
        if ('selected' in attrs) select.value = attrs.value ?? '';
      }
      continue;
    }
    const el = makeElement(tag, attrs, page);
    if (tag === 'select') selects.push(el);
    elements.push(el);
  }
  return elements;
}

function makeContainer(id, page) {
  const el = makeElement('div', { id }, page);
  let html = '';
  let children = [];
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set(value) {
      html = String(value);
      children = parseElements(html, page);
    },
  });
  el.querySelector = (selector) => children.find((c) => !c.removed && matches(c, selector)) || null;
  el.querySelectorAll = (selector) => children.filter((c) => !c.removed && matches(c, selector));
  return el;
}

/**
 * Open Almsy on a stand-in page.
 * @param {{ idb?: object, confirm?: (message: string) => boolean, persist?: (() => Promise<boolean>) | null }} options
 */
export async function openPage(options = {}) {
  const idb = options.idb || createFakeIndexedDB();
  const page = { idb, elementCount: 0, downloads: [], confirms: [], fetched: [], persistCalls: 0 };
  page.confirmAnswer = options.confirm || (() => true);

  const root = makeContainer('app-root', page);
  root.innerHTML = '<div class="card"><h2>Loading Almsy Desk…</h2></div>';
  const nav = makeElement('div', { id: 'step-nav' }, page);
  const tabs = ['profile', 'import', 'validate', 'generate'].map((step) =>
    makeElement('button', { class: 'step-tab', 'data-step': step }, page)
  );
  const statics = {
    'app-root': root,
    'step-nav': nav,
    'footer-disclaimer': makeElement('div', { id: 'footer-disclaimer' }, page),
    'footer-session-notice': makeElement('div', { id: 'footer-session-notice' }, page),
    'footer-supported': makeElement('a', { id: 'footer-supported' }, page),
  };

  const blobs = new Map();
  const documentStub = {
    getElementById: (id) => statics[id] || root.querySelector(`#${id}`),
    querySelectorAll: (selector) => (selector === '.step-tab' ? tabs : root.querySelectorAll(selector)),
    createElement(tag) {
      const el = makeElement(tag, {}, page);
      if (tag === 'a') {
        el.click = () => {
          page.downloads.push({ fileName: el.download, blob: blobs.get(el.href) || null });
          return Promise.resolve();
        };
      }
      return el;
    },
  };

  const windowStub = {
    confirm(message) {
      page.confirms.push(String(message));
      return Boolean(page.confirmAnswer(String(message)));
    },
    location: { reload() {} },
  };

  const storage =
    options.persist === null
      ? undefined
      : {
          persist: async () => {
            page.persistCalls += 1;
            return options.persist ? options.persist() : true;
          },
        };

  class FakeFileReader {
    readAsText(file) {
      Promise.resolve(file.text()).then((text) => {
        this.result = text;
        if (this.onload) this.onload();
      });
    }
    readAsDataURL(file) {
      Promise.resolve(file.arrayBuffer()).then((buf) => {
        this.result = `data:${file.type || 'application/octet-stream'};base64,${Buffer.from(buf).toString('base64')}`;
        if (this.onload) this.onload();
      });
    }
  }

  async function fakeFetch(address) {
    const url = String(address);
    page.fetched.push(url);
    if (page.failFetchOnce && page.failFetchOnce.test(url)) {
      page.failFetchOnce = null;
      throw new Error('Failed to fetch');
    }
    const m = url.match(/^\.\/((?:fonts|fixtures)\/[\w.-]+)$/);
    if (!m) throw new Error(`The test page has no network: ${url}`);
    const bytes = fs.readFileSync(path.join(appRoot, m[1]));
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      text: async () => bytes.toString('utf8'),
    };
  }

  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('document', documentStub);
  define('window', windowStub);
  define('navigator', storage ? { storage } : {});
  define('indexedDB', idb);
  define('FileReader', FakeFileReader);
  define('fetch', fakeFetch);
  URL.createObjectURL = (blob) => {
    const href = `blob:almsy-test-${blobs.size + 1}`;
    blobs.set(href, blob);
    return href;
  };
  URL.revokeObjectURL = () => {};

  pageCounter += 1;
  await import(`${pathToFileURL(path.join(appRoot, 'app.js')).href}?page=${pageCounter}`);

  page.root = root;
  page.html = () => root.innerHTML;
  /** The words on the screen, without the tags. */
  page.text = () => unescapeHtml(root.innerHTML.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '));
  page.find = (selector) => root.querySelector(selector);
  page.findAll = (selector) => root.querySelectorAll(selector);
  page.click = async (selector) => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Nothing on the screen matches ${selector}`);
    await el.click();
    await page.settle(); // work the click started and did not wait for
  };
  page.setValue = async (selector, value) => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Nothing on the screen matches ${selector}`);
    el.value = String(value);
    await el.dispatch('input');
    await el.dispatch('change');
  };
  page.setChecked = async (selector, checked) => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Nothing on the screen matches ${selector}`);
    el.checked = Boolean(checked);
    await el.dispatch('change');
  };
  page.pickFile = async (selector, file) => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Nothing on the screen matches ${selector}`);
    const bytes = file.bytes || Buffer.from(file.text ?? '', 'utf8');
    el.files = [
      {
        name: file.name,
        type: file.type || '',
        text: async () => Buffer.from(bytes).toString('utf8'),
        arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      },
    ];
    await el.dispatch('change');
    await page.settle();
  };
  page.goto = async (step) => {
    const tab = tabs.find((t) => t.dataset.step === step);
    await nav.dispatch('click', tab);
  };
  /** Lets work that nobody awaits (a file being read, a prompt being decided) finish. */
  page.settle = async (rounds = 20) => {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  page.downloadText = async (index) => {
    const d = page.downloads.at(index);
    return d && d.blob ? d.blob.text() : null;
  };

  // init() is not awaited by app.js: wait until the first screen is drawn.
  for (let i = 0; i < 500 && root.innerHTML.includes('Loading Almsy Desk'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  if (root.innerHTML.includes('Loading Almsy Desk')) throw new Error('Almsy did not start on the test page');
  return page;
}

/** A made-up donor sheet in the layout of fixtures/sample-140.csv. */
export function donorCsv(rows) {
  const header = 'Donor Full Name,Street Address,City,Province,Postal Code,Gift Date,Donation Amount,Payment Method';
  const lines = rows.map((r) =>
    [r.name, r.street || '1 Example St', r.city || 'Toronto', r.province || 'ON', r.postal || 'M4W 1B7', r.date, r.amount, r.method || 'Cheque'].join(',')
  );
  return [header, ...lines].join('\n') + '\n';
}

export { createFakeIndexedDB };
