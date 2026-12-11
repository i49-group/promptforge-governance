# Changelog

`@i49-group/governance-pdp` and `@i49-group/plugin-hermes` share one version.

## 0.3.0

- **Operational threshold predicates (`ToolPolicy.rules[]`, P-505).** Additive `ToolPolicyCondition`
  support (`lt`, `lte`, `gt`, `gte`, `eq`, `neq`, `in`, `not_in`, `contains`, `matches_prefix`)
  evaluated in-process against `resource_hints` / tool arguments in both
  `@i49-group/governance-pdp` and `hermes-plugin/pdp.py`.
- **Fail-closed semantics.** Missing or unparseable fields fail closed to the strictest effect
  declared in the tool's `rules[]` (at least `require_approval`, or `deny` if any rule has
  `effect: 'deny'`). Unknown operators and malformed rules fail closed to `deny`. Rules are
  monotonic (`most-restrictive-wins`) and never loosen a base `require_approval` or `deny`.
- **Cross-language parity.** 17 new golden vectors added to `conformance/vectors.json` verified
  identically by TypeScript and Python conformance suites. 100% backward-compatible for bundles
  without `rules[]`.

## 0.2.1

- **Staged releases.** Each version is staged on npm by the `publish` workflow and goes live only
  after a maintainer approves it with 2FA. No npm token exists for either package.
- The governance-pdp README links the public guides instead of private documents.

## 0.2.0

First version published to npm.

- **Renamed** from `@promptforge/*` to `@i49-group/*`. The `@promptforge` name on npm belongs to an
  unrelated publisher, so the old install lines pointed at a name this project does not control.
- **`getLastBundleFetch()`** reports how the last bundle fetch ended: `ok`, `not_found` (PromptForge
  has no policy for this agent), `failed` (unreachable or another error), or `unverified`. A host can
  now record "no policy" and "unreachable" as different facts.
- **`headers` option** adds headers to every fetch, e.g. PromptForge's enforcement-point identity
  headers.
- **Pack and bundle load independently.** A missing or failed content pack no longer stops the
  policy bundle from loading.
- **Published with provenance** from the `publish` workflow.

## 0.1.0

Source only, never published.
