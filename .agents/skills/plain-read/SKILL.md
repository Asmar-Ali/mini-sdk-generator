---
name: plain-read
description: >-
  Reads one or more source code files and explains them as a clean, interactive
  plain-English flow abstracted above syntax. Use when the user asks to read,
  summarize, review, or understand code files in plain English, invokes
  /plain-read, or asks to zoom, trace, group, or audit steps from a previous
  plain-read walkthrough.
---

# Plain-Read: Interactive Plain-English Code Reader

Translate source code into a human-first, plain-English reading view that hides
syntactic noise, groups low-level operations into logical steps, and stays
strictly grounded in the actual code so bugs and side effects are never glossed
over.

## When Invoked

1. **Identify target file(s):**
   - Use the file path(s), folder, or `git diff` the user named.
   - If the user did not specify a file, ask which file(s) they want to read (or
     offer the currently open / recently modified files).
   - If the user points to more than ~5 files at once, start with a high-level
     file map and ask which 1–3 files to dive into first.
2. **Read the full target file(s)** before writing anything. Never guess or
   extrapolate unread code.
3. **Order for human comprehension, not file order:**
   - Start with the main entry point / exported public API, then follow the
     logical flow into helper functions.
   - Skip pure boilerplate (imports, trivial type aliases, re-exports) unless
     they carry non-obvious behavior; mention them in one brief line if useful.

## Core Translation Rules

- **Intent & data flow over syntax.** Never narrate syntax line-by-line (bad:
  *"Declares `const res = []` and iterates with a `for` loop"*). Instead group
  related lines into one meaningful step (good: *"Collects all endpoints that
  require authentication (`L42-L55`)"*).
- **Semantic chunking.** Collapse each function into **3–7 logical steps**. If a
  function genuinely has more than 7 distinct phases, group them under bold
  sub-phases.
- **Exact provenance.** Attach a short stable ID to every section/function
  (`F1`, `F2`, ...) and every step (`F1.1`, `F1.2`, ...), plus exact line ranges
  (`L12-L24`). IDs let the user interact with specific parts in follow-up turns.
- **Zero "smooth lies" (critical for reviewing AI-generated code).** Plain
  English must never hide bugs, edge cases, or side effects. Explicitly mark:
  - `⚡` **Side effect / I/O / mutation** (network call, disk write, mutating an
    input argument or shared state)
  - `↩️` **Early exit / throw / bailout** (guard clause, error throw, early
    return)
  - `⚠️` **Gotcha / risk** (swallowed error, silent fallback, hardcoded limit,
    mismatch between function name and actual behavior, missing edge-case check)
- **Keep terminology plain.** Explain domain terms once in simple language. Keep
  actual code identifiers only when naming the function, key data structure, or
  tricky variable being discussed.

## Output Format

Follow the structure below (see [sample-output.md](./examples/sample-output.md)
for a complete example):

### 1. Header & TL;DR
- File path(s) and total line count.
- **2–3 plain-English sentences:** What this code is responsible for, what it
  takes in, and what it produces.

### 2. Big-Picture Flow
- A short visual flow (plain arrow chain or compact Mermaid flowchart) showing
  how the main functions or files connect in execution order.

### 3. Function-by-Function Story
For each important function/class/block (in reading order):

```markdown
#### `[F1]` `functionName` (`L10-L58`)
**In plain English:** One-sentence summary of its job.
- **`F1.1`** (`L12-L18`) ↩️ Guard / input check described in plain English.
- **`F1.2`** (`L20-L34`) Logical step combining several lines of setup/transform.
- **`F1.3`** (`L36-L48`) ⚡ Calls external service or mutates state — note what happens on failure.
- **`F1.4`** (`L50-L58`) Formats and returns the final result.
```

Keep boilerplate/trivial helpers collapsed in a single brief **"Small Helpers"**
bullet list at the bottom unless the user asks to zoom into them.

### 4. Watch-Outs (Review Lens)
- 1–5 concrete, line-anchored things worth double-checking (swallowed errors,
  hidden state mutations, surprising defaults, edge cases).
- Only report real observations from the code. If nothing stands out, write
  *"No obvious gotchas spotted."*

### 5. Interactive Controls Footer
End every walkthrough with a compact 1-line prompt menu so the user knows how to
navigate:

> **Interact:** `zoom F1.2` (line-by-line detail) · `code F1.2` (show raw code) · `trace F1` (inline called functions) · `group F1.1-F1.3 as "..."` (fold steps) · `risks F1` (deep bug/edge-case audit) · `diff` (plain-English git changes)

## Handling Interactive Follow-Ups

When the user replies with a command (or natural-language equivalent):

- **`zoom <ID>` / `expand <ID>`**: Break that single step down into finer
  plain-English sub-steps (`F1.2a`, `F1.2b`, ...) covering every branch,
  condition, loop, and edge case, anchored to exact lines.
- **`code <ID>`**: Show the exact raw source lines for `<ID>` with a brief
  annotation mapping the plain-English step directly to the syntax.
- **`trace <ID>`**: Walk through `<ID>`'s execution path by **inlining** the
  plain-English steps of any helper functions it calls (even across other files)
  so the user can read one continuous story without jumping around.
- **`group <ID-range> as "<name>"`**: Re-render that function's outline with the
  selected steps collapsed into one named higher-level step. Ask if the user
  wants this only as a reading view or also refactored into an actual helper
  function in the code.
- **`risks [ID]` / `audit [ID]`**: Switch to skeptical code-reviewer mode for
  that file or function — check error handling, boundary conditions, null/empty
  inputs, concurrency/ordering, security, and mismatches between comments/names
  and actual code.
- **`diff`**: Read `git diff` (staged + unstaged, or a specified commit/branch)
  and explain **behavioral changes** in plain English (what changed, what stayed
  the same, and any risky side effects).
