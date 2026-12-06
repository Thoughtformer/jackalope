# Usage and Quota Configuration

## What the Usage panel displays

The backend creates one usage view per discovered provider. It calculates activity from job attempts, not from provider billing pages:

- **Day:** runs started during the current local calendar day.
- **Week:** runs started during the rolling seven-day display series.
- **Week tokens:** the sum of recorded attempt token totals when token data exists; otherwise it is omitted.
- **Quota:** the most recent current observation, or “Quota unrecorded” when no valid current observation exists.
- **Source:** provider telemetry, manual entry, or stale state.
- **Observed:** the observation timestamp.
- **Resets:** the reset time when one is known.
- **Limit reached:** a high-priority state that is also considered low quota.

The UI renders Day and Week as relative meters. Their maximum is the largest value currently present in the returned provider set, with a minimum scale of one. This is a visual comparison of local activity, not a percentage of a provider’s allowance. A zero-run provider still appears.

Usage data is refreshed through the control snapshot. It is not a complete account billing report, and missing telemetry is not treated as unused quota.

## Automatic observations

Provider adapters can read quota information where supported. Codex reads rate-limit and usage data through its local client protocol. Gemini invokes its local `/usage` command and decodes its quota groups. Provider completion events also record token counts when the adapter reports them. A provider-reported quota limit is stored with `source: 'provider'`, marks the provider limited, preserves the job, and can trigger safe read-only reassignment when auto-switch is enabled.

The router treats a fresh observation as active until its reset time, or for five hours when no reset is supplied. A fresh provider marked limited, or with 5% or less remaining, is excluded from normal routing. The UI highlights quota at 15% or less, while the routing threshold is 5%.

## Record quota observation

The form currently accepts:

| Field | Current behavior |
|---|---|
| Provider | Required; must match a discovered provider ID |
| Remaining (%) | Optional number from 0 through 100; blank means unknown/null |
| Limit reached | Optional checkbox; records a hard limit even when percentage is unknown |

Submitting calls `usage.record`. The backend stores `remaining`, `limited`, `resetsAt` (currently null from this UI), `source: 'manual'`, and `observedAt`. Invalid provider IDs, nonnumeric values, and percentages outside 0–100 are rejected.

The form does not currently collect a reset time, model, quota window, account/surface, evidence URL, or an explanation of where the observation came from. Those are important gaps if this section is redesigned for external-agent review or multiple quota pools.

## Current stored shape

An observation is conceptually:

```json
{
  "remaining": 42,
  "limited": false,
  "resetsAt": null,
  "source": "manual",
  "observedAt": "2026-12-03T12:00:00.000Z"
}
```

Provider telemetry may add `windows` and provider-specific quota details. The usage view exposes the active observation, seven daily series entries, week totals, and quota metadata.

## Current capabilities and limitations

The system can count local runs, sum known tokens, display daily/weekly activity, record manual quota state, read some CLI quota telemetry, identify stale observations, avoid low-quota providers, preserve quota-limited work, and perform bounded read-only fallback. It cannot currently provide authoritative billing, distinguish every account/model quota pool, infer quota from absence of activity, or let the user edit reset windows from the panel.

## Reconsideration guidance

For a stronger design, separate task activity from provider quota observations. Store provider, account/surface, model or pool, remaining percentage, limit state, reset time, observation source, freshness, and evidence. Display telemetry freshness and unknown values explicitly. Keep local run counts and provider-reported quota side by side, and make any automatic handoff explain the exact threshold and observation that caused it.
