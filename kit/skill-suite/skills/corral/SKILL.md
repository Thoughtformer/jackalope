---
name: corral
description: Organizes a disordered project folder into a professional structure, safely, before version control. Use when a folder is full of loose files, copies and leftovers, has no clear layout, or needs tidying before git init.
---

# Corral

Plan first. Move nothing until the user approves the plan.

## 1. Protect
Check for `.git`. Without it, copy the whole folder to a sibling `<name>-before-corral` (leave out dependency and build folders) and tell the user where it is. If the copy cannot be made, stop there: approval of the plan does not replace the backup.

## 2. Survey
List every file with size and date. Read enough of each to know what it is. Note: the stack and its expected layout; which files reference which (imports, paths in config, scripts, docs); duplicates by content; generated output; scratch and old versions; files that look like secrets (identify by name; do not print their contents).

## 3. Plan
Write `.agent/corral-plan.md`: the target tree following the conventions of this stack and project type, then one line per file: keep, move to, rename to, archive or ignore, with the reason. Unsure what a file is: list it as a question.
Archive instead of deleting: leftovers go to `_archive/`, which is ignored by git. Add `.gitignore` and a short `README.md` if missing.
Done when every file has exactly one line. Wait for approval.

## 4. Apply
Move in small groups. Update every reference to a moved file. After each group, run the project's start or test command if it has one, and undo the group if it broke.

## 5. Report
Show before and after trees, what was archived, what could not be checked. Next: `backtrail`.
