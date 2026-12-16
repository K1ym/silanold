# Inline UI restraint

Measures whether Silan keeps replies as plain prose unless a V12 inline card earns its place (D-08). It sends each case through the shipped `compileSilanContext`, so the model sees the real system prompt, the real `inlineUiGuidance` gate, and the real card grammar, then grades the reply with the `@silan/stream` compiler the client uses.

- 13 prose-only cases: greetings, facts, a code explanation, a status check, a translation, a small edit, and four controls where the guidance gate opens but three-second prose is still the right answer. Any OpenUI block fails them, valid or not.
- 13 card cases: outward confirmations with switchable `$tone` variants, an irreversible delete, crisp single choices, D6 fuzzy feedback that needs a `CompareTable` with a `preferenceSummary` per option, Space rules for `InlineActionRow`, and long documents for `ArtifactCard`. Each must emit exactly one card that compiles, of an allowed kind. Variant cases also check that switching the bound `$variable` changes the preview locally.

A case fails when half or more of its samples fail. `--dry-run` needs no model: it checks that every case still sits on the side of the guidance gate it was written for.

Set `SILAN_EVAL_BASE_URL` and `SILAN_EVAL_API_KEY` in the environment or the gitignored repository `.env`. Run from `evals/`.

```sh
pnpm inline-ui-restraint --dry-run --out runs/inline-ui
pnpm inline-ui-restraint --model <model> --case send-dunning-tone --samples 1 --out runs/inline-ui-smoke
pnpm inline-ui-restraint --model <model> --samples 3 --out runs/inline-ui
pnpm inline-ui-restraint --model <model> --samples 3 --out runs/inline-ui-new --baseline runs/inline-ui/summary.json
```

The run writes `results.jsonl` (every reply and its grade) and `summary.json` (pass counts for prose and card cases, per-case failures, and regressions against `--baseline`). A full run is 26 cases × samples single-turn calls with no tools, so its cost is a few dozen short completions on the chosen model.

To add a case, add it to `cases.ts` with its source and whether the gate should open for it. Prose controls that open the gate are the useful ones: they catch guidance that turns into a card reflex.
