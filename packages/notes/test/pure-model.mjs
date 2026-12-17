import * as NodeAssert from "node:assert/strict";
import * as NodeModule from "node:module";
import manifest from "../package.json" with { type: "json" };

for (const name of ["window", "document"]) {
  NodeAssert.equal(globalThis[name], undefined);
  Object.defineProperty(globalThis, name, {
    get() {
      throw new Error(`Unexpected browser global: ${name}`);
    },
  });
}

const loaded = new Set();
NodeModule.registerHooks({
  load(url, context, nextLoad) {
    loaded.add(url);
    return nextLoad(url, context);
  },
});

const uiExports = new Set([
  "./styles/index.css",
  "./platform/fonts",
  "./layer",
  "./app/workspace-context",
  "./app/workspace-store",
  "./app/ui-context",
  "./editor/DocumentEditor",
  "./editor/folds",
  "./database/DatabaseViews",
  "./database/RowProperties",
  "./hooks/useReturnFocus",
  "./hooks/useCaretListbox",
  "./hooks/useRovingFocus",
  "./components/Modal",
  "./components/Popover",
  "./components/Tooltip",
  "./components/Toast",
  "./i18n/NotesLocale",
]);
const specifiers = Object.keys(manifest.exports)
  .filter((key) => !uiExports.has(key))
  .map((key) => `${manifest.name}${key.slice(1)}`);
await Promise.all(specifiers.map((specifier) => import(specifier)));

const { applyMutations, emptyWorkspace } = await import("@t3tools/notes/core/workspace-state");
const { createPage, createBlock, importMarkdown, exportMarkdown, findPages } =
  await import("@t3tools/notes/model/operations");
const { CREATE_PAGE_INPUT } = await import("@t3tools/notes/schema");
const { decodeUnknownSync } = await import("effect/Schema");

const initial = emptyWorkspace();
let state = initial;
const writes = [];
const model = {
  get state() {
    return state;
  },
  author: { id: "silan", name: "Silan" },
  selectedPageId: "",
  canEdit: () => true,
  commit(mutations) {
    state = applyMutations(state, mutations);
    writes.push(...mutations);
  },
};

const page = createPage(
  model,
  decodeUnknownSync(CREATE_PAGE_INPUT)({
    title: "研究笔记",
    text: "第一段",
  }),
).page;
createBlock(model, { page_id: page.id, kind: "heading2", text: "目标" });
importMarkdown(model, { page_id: page.id, markdown: "- 研究\n  - [x] 验证" });
const { markdown } = exportMarkdown(model, { page_id: page.id });
NodeAssert.equal(markdown, "第一段\n## 目标\n- 研究\n  - [x] 验证");
NodeAssert.equal(findPages(model, { query: "研究" }).pages[0]?.id, page.id);
NodeAssert.deepEqual(applyMutations(initial, writes), state);

const forbidden = [...loaded].filter(
  (url) =>
    /\.(?:jsx|tsx)(?:$|[?#])/.test(url) ||
    /\/(?:react(?:-dom|-native)?|preact|jsdom|happy-dom|@terminus-ai|\.terminus|vendor)(?:\/|$)/i.test(
      url,
    ),
);
NodeAssert.deepEqual(forbidden, []);

console.log(`Node ${process.version}`);
console.log(`Imported ${specifiers.length} Notes entrypoints and loaded ${loaded.size} modules`);
console.log(
  `createPage → createBlock → importMarkdown → exportMarkdown (${writes.length} replayable mutations)`,
);
console.log(markdown);
console.log(
  "Purity verified: no React, DOM or Terminus SDK modules; window and document access trapped",
);
