import '../scripts/test-state.mjs';
import assert from "node:assert/strict";
import test from "node:test";
import { planMessages } from "../scripts/supervised-locales/messages.mjs";

const sourcePath = "locales/pt_BR/menu.json";
const firstPath = "locales/x-demo/menu.json";
const secondPath = "locales/zh-Hant/menu.json";
const text = (object) => JSON.stringify(object, null, 2) + "\n";
const original = { z: "Olá\n🌱", actions: { open: "Abrir" } };
const files = new Map([
  [sourcePath, text(original)],
  [firstPath, text({ z: "Z" })],
  [secondPath, text({ actions: { close: "關閉" } })],
]);
const entry = { namespace: "menu", key: ["actions", "open"], values: { "x-demo": "Open", "zh-Hant": "開啟" } };
const sync = {
  phase: "sync", source: "pt_BR", targets: ["x-demo", "zh-Hant"],
  namespaces: ["menu"], files, entries: [entry],
};

test("sync adds only target leaves, preserving siblings and inputs", () => {
  const before = structuredClone(sync);
  assert.deepEqual(planMessages(sync), new Map([
    [firstPath, text({ z: "Z", actions: { open: "Open" } })],
    [secondPath, text({ actions: { close: "關閉", open: "開啟" } })],
  ]));
  assert.deepEqual(sync, before);
});

test("new-key appends source messages in input order without interpreting ICU", () => {
  const message = "{n, plural, one {# item} other {# items}}";
  const entries = ["total", "all"].map(name => ({
    namespace: "menu", key: ["items", name], values: { pt_BR: message },
  }));
  assert.deepEqual(planMessages({ ...sync, phase: "new-key", entries }), new Map([
    [sourcePath, text({ ...original, items: { total: message, all: message } })],
  ]));
});

test("rejects unsafe scope, duplicates, wrong locale sets and invalid leaves", () => {
  for (const change of [
    { phase: "other" }, { phase: "new-key" }, { targets: ["pt_BR"] },
    { targets: ["x-demo", "zh-Hant", "x-demo"] }, { source: "../pt_BR" },
    { namespaces: ["menu", "../other"] }, { entries: [entry, entry] },
    { phase: "new-key", entries: [{ ...entry, values: { pt_BR: "Abrir" } }] },
    ...[{}, { "x-demo": "Open" }, { ...entry.values, pt_BR: "Abrir" },
      ...[null, 1, " ", []].map(value => ({ ...entry.values, "x-demo": value })),
    ].map(values => ({ entries: [{ ...entry, values }] })),
  ]) assert.throws(() => planMessages({ ...sync, ...change }));

  for (const key of [[], ["actions"], ["z", "child"], ["__proto__", "x"],
    ["constructor"], ["prototype"], [".."], ["a/b"], [""], [1]]) {
    assert.throws(() => planMessages({ ...sync, phase: "new-key",
      entries: [{ ...entry, key, values: { pt_BR: "Novo" } }] }));
  }
});

test("sync requires a source string and canonical, additive target files", () => {
  for (const key of [["actions"], ["missing"]]) {
    assert.throws(() => planMessages({ ...sync, entries: [{ ...entry, key }] }));
  }
  for (const bad of [undefined, "{", '{"a":"b"}\n', '{\n  "a": "b",\n  "a": "c"\n}\n',
    text([]), text({ actions: "a" }), text({ actions: { open: {} } }), text(original)]) {
    assert.throws(() => planMessages({ ...sync, files: new Map(files).set(secondPath, bad) }));
  }
});
