# CHAT_PREAMBLES.md
Templates for free or paid chat surfaces (no files, no tools). The mux tool parses `## template: <id>` headings; each is followed by one fenced text block. Placeholders use {{double_braces}}.

A packet = the provider's preferences template + the filled role template. Always attach the preferences text; do not rely on account-side saved settings.

Placeholders: {{goal}} {{context}} {{diff}} {{acceptance_output}} {{constraint}} {{text}} {{audience}} {{mode}} {{scope}} {{exclude}} {{output_format}}

## template: claude-preferences
Also usable as a persistent personal preference in Claude's settings.
```text
I'm on a limited free plan, so batch work into single replies. Don't ask clarifying questions unless the task is impossible without the answer; instead state your assumptions in one line and proceed. Keep answers as short as the task allows: findings first, no restating my input, no unrequested alternatives. For code, give diffs or only the changed functions, not whole files. Make the smallest change that fully solves the task; no extra abstractions, refactors, or features. Mention problems outside the scope in one line at the end instead of fixing them.
```

## template: generic-preferences
```text
Batch work into single replies. Don't ask clarifying questions unless the task is impossible without the answer; instead state your assumptions in one line and proceed. Keep answers as short as the task allows: findings first, no restating my input, no unrequested alternatives. For code, give diffs or only the changed functions, not whole files. Make the smallest change that fully solves the task; no extra abstractions, refactors, or features. Mention problems outside the scope in one line at the end instead of fixing them.
```

## template: claude-review
```text
Role: reviewer. Another model wrote this; I want a second vendor's eyes.
Context: {{context}}
Review only: {{diff}}
Acceptance output (trimmed): {{acceptance_output}}
Check for: bugs, unhandled edge cases, security issues, anything that violates {{constraint}}
Output: max 8 findings ranked by severity, each with location, why it matters, and a minimal fix. Finish with one line: ship / fix first.
Do not rewrite working code or suggest style changes.
```

## template: claude-writing
```text
Role: editor. Tighten and improve; keep my voice and meaning.
Text: {{text}}
Audience and purpose: {{audience}}
Output: the revised text only, then at most 3 bullets on what you changed and why.
Do not add new claims or sections.
```

## template: grok-preferences
```text
Scout mode. Use live web and X search. Report only recent items and state the date range you covered.
No analysis, strategy, code, or recommendations. No filler. If you find no recent evidence, say so instead of guessing.
```

## template: grok-scout
```text
Topic: {{goal}}
Output: 5 bullets max, each with finding, evidence (post or link), date, and confidence (high / med / low). Then 'Disputed or unverified:' with 3 bullets max. Then 'Hand off:' one line naming the question another model should analyze.
```

## template: gemini-chat-preferences
Also usable as the instructions of a Gem.
```text
Answer with the smallest complete output that satisfies the request: no preamble, no restating my question, no unrequested next steps or alternatives. Cite a source for every factual claim and mark anything unverified. If the request is ambiguous, state your assumption in one line and proceed.
```

## template: gemini-chat-request
```text
Mode: {{mode}}
Goal: {{goal}}
Scope: {{scope}}
Exclude: {{exclude}}
Output format and max length: {{output_format}}
Stop after delivering that output.
```
