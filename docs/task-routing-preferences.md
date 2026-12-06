# Task Routing Preferences

## Backend configuration

Task labels and default provider orders are defined in `src/workflows.mjs` as `taskRoutes`. Saved user overrides live in `state.preferences.routes` and are changed through the `preference.save` action. The UI selects one task, one first choice, and one fallback, then sends an ordered provider list.

Default task routes:

| Task | Default order |
|---|---|
| requirements | codex, gemini |
| research | gemini-deep-research, gemini, codex, chatgpt-web |
| trends | grok, gemini |
| analysis | gemini, codex, claude |
| architecture | gemini, codex, claude |
| strategy | codex, gemini, claude |
| ux | gemini, codex, claude |
| design | nano-banana, gemini, claude, chatgpt-images |
| logo | chatgpt-images, nano-banana |
| media | nano-banana, chatgpt-images |
| video | flow |
| scaffold | codex, gemini |
| implementation | codex, gemini |
| frontend | gemini, codex, claude |
| testing | codex, gemini |
| review | claude, codex, gemini |
| defensive | gemini, codex, claude |
| writing | claude, codex, notebooklm, gemini |
| launch | claude, codex, gemini |
| conversation | codex, gemini |

The visible catalog may contain provider IDs that are manual/browser or specialized surfaces. They are candidates only if discovered and available.

## Selection and dispatch process

When a job is routed, the backend builds an order from a pinned provider (if any), the saved route for the task, or the default `taskRoutes` entry. Duplicate IDs are removed. Providers are filtered out when unavailable, explicitly excluded, incompatible with the requested access, currently limited/at 5% or less based on fresh quota data, or unable to provide a pinned model.

Workspace-write jobs require a CLI provider with `supportsWorkspaceWrite === true`. This prevents a browser/manual provider from being selected for an operation that needs direct project access. Read-only work can use a manual handoff when that provider is the first eligible choice.

The first remaining provider wins. A fallback is therefore an ordered recovery candidate, not a parallel reviewer. If all candidates are ineligible, the job remains for handoff or recovery rather than silently dispatching to an unsuitable provider.

For CLI providers without a pinned model, the router currently chooses provider-specific defaults. Gemini favors Neon for urgent or architecture/analysis/defensive/design work and Hydrogen or Carbon for lighter work. Codex favors Astra for urgent work and Sol otherwise; effort defaults to high for urgent, low for low priority, and medium otherwise.

Quota-limited read-only work may be automatically retried on another provider when `autoSwitch` is enabled, the job is not pinned, and fewer than three attempts have occurred. Workspace-write or pinned work is preserved for handoff instead of being moved silently.

## What changing the controls means

Changing **Task** chooses the key under which the route is stored. Changing **First choice** changes the first eligible provider considered for future jobs of that task. Changing **Fallback** adds the next provider in the ordered route. Saving does not rewrite the allocation snapshot, change provider capabilities, or migrate existing jobs. It changes future route resolution only.

The current UI exposes one first choice and one fallback, while the backend accepts an ordered array and can represent more than two candidates. This is a useful future extension point for richer policies, but the current screen should be described as a two-choice editor.

## Role and workflow implications

Workflows should name the task type and access level for each step, then let routing select an eligible provider. A role should not treat the editorial allocation table as proof that a provider is installed or entitled. Record the selected provider, model, effort, route reason, quota state, and verification owner in job evidence so a human can understand why dispatch happened.

## Change log

### 2026-12-05

**First choice** and **Fallback** both list the browser chat providers Claude, ChatGPT, Gemini, and Grok alongside CLI providers. Each dropdown selects a provider. Individual signed-in browser sessions and accounts do not have separate entries. [Dropdown code](../public/app.mjs#L169) · [Provider catalog](../src/providers.mjs#L19)
