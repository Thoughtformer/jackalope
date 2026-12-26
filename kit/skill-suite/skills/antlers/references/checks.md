# Checks

## Measured
- Contrast: body 7:1 preferred (4.5:1 floor), large text and UI parts 3:1, focus ring 3:1.
- Targets at least 24x24 CSS px, or spaced that far apart.
- Keyboard reaches everything; focus visible and never covered; Esc closes; drag has a non-drag way.
- Reduced motion honored.
- No horizontal scroll at 390 px; capped width on very wide screens.

## States, each seen on screen
Empty, loading, partial, full, error (what happened and how to fix it), success, disabled, offline, first run.

## Worst-case data
Very long and unbroken text, one-character names, missing fields, zero items, thousands of items, huge numbers, slow and failed network.

## Usability
Status visible; user's own words; undo or exit; consistent; errors prevented; choices visible instead of remembered; shortcuts; nothing irrelevant; recoverable errors; help in context.

## Sequence
Settle the direction early. Save the fine polish pass until features are stable.
