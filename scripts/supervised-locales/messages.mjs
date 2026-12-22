const reserved = new Set(["__proto__", "constructor", "prototype"]);
const encode = (tree) => JSON.stringify(tree, null, 2) + "\n";

function checkSegment(name) {
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-]+$/.test(name) || reserved.has(name)) {
    throw new Error("Unsafe locale, namespace or message segment");
  }
}

function checkNames(names) {
  const seen = new Set();
  for (const name of names) {
    checkSegment(name);
    const folded = name.toLowerCase();
    if (seen.has(folded)) throw new Error(`Duplicate name: ${name}`);
    seen.add(folded);
  }
}

function isBranch(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkMessage(value) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed()) {
    throw new Error("Expected a nonblank message string");
  }
}

function readTree(files, path) {
  const text = files.get(path);
  if (typeof text !== "string") throw new Error(`Missing locale file: ${path}`);
  const tree = JSON.parse(text);
  // Duplicate properties disappear on parse, so they cannot round-trip either.
  if (!isBranch(tree) || encode(tree) !== text) throw new Error(`Expected canonical JSON object: ${path}`);
  return tree;
}

function visit(tree, key, value) {
  const writing = value !== undefined;
  for (const part of key.slice(0, -1)) {
    if (!Object.hasOwn(tree, part) && writing) tree[part] = {};
    if (!Object.hasOwn(tree, part) || !isBranch(tree[part])) {
      throw new Error(`Expected message group: ${part}`);
    }
    tree = tree[part];
  }
  const leaf = key.at(-1);
  if (!writing) return checkMessage(Object.hasOwn(tree, leaf) ? tree[leaf] : undefined);
  if (Object.hasOwn(tree, leaf)) throw new Error(`Message already exists: ${key.join(".")}`);
  tree[leaf] = value;
}

export function planMessages({ phase, source, targets, namespaces, files, entries }) {
  if (phase !== "new-key" && phase !== "sync") throw new Error("Unknown message phase");
  if (!(files instanceof Map) || ![targets, namespaces, entries].every(Array.isArray) ||
      !namespaces.length || (phase === "sync" && !targets.length)) throw new Error("Invalid message scope");
  checkNames([source, ...targets]);
  checkNames(namespaces);
  const locales = phase === "sync" ? targets : [source];
  const trees = new Map();
  const changes = new Map();
  for (const { namespace, key, values } of entries) {
    if (!namespaces.includes(namespace) || !Array.isArray(key) || !key.length) {
      throw new Error("Invalid message namespace or key");
    }
    for (const part of key) checkSegment(part);
    if (!isBranch(values) || Object.keys(values).length !== locales.length) {
      throw new Error("Expected exactly the phase locales");
    }
    for (const locale of phase === "sync" ? [source, ...targets] : [source]) {
      const path = `locales/${locale}/${namespace}.json`;
      if (!trees.has(path)) trees.set(path, readTree(files, path));
      const tree = trees.get(path);
      if (phase === "sync" && locale === source) {
        visit(tree, key);
        continue;
      }
      if (!Object.hasOwn(values, locale)) throw new Error(`Missing message for ${locale}`);
      checkMessage(values[locale]);
      // Earlier additions count as existing leaves, including duplicate entries.
      visit(tree, key, values[locale]);
      changes.set(path, tree);
    }
  }
  return new Map(Array.from(changes, ([path, tree]) => [path, encode(tree)]));
}
