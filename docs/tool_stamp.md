# The tool stamp (`tool-stamp/1`)

Written 2026-12-10. One shape, used by every Observatory tool, for "which code produced
this result". Each tool has its own release number and its own git checkout; before this,
each recorded a different subset (a 12-character commit, a code hash, or neither), and a
copy-paste or image run started through the toolkit recorded the **toolkit's** commit
beside the detector's version.

The stamp is what a finding carries to the review webapp, the website and evidence.guide
(`provenance.components[]`: `name`, `version`, `version_status`, `commit`).

## Fields

| Field | Value |
|---|---|
| `schema` | `"tool-stamp/1"` |
| `tool` | The distribution name in the tool's `pyproject.toml` (`forensic-metascience-ai-toolkit`, `metascience-observatory-image-analysis`, `copy-paste-detector`, `rngdetect`, `spectra-analyzer`). |
| `version` | The release number, `__version__`. Bumped by hand: MAJOR when an output schema breaks a reader, MINOR when the same paper may now get different findings, PATCH when results provably do not change. |
| `git_commit` | The full 40-character commit of the tool's own checkout, or `null` outside a checkout. Never shortened: evidence.guide accepts only a full hash. |
| `git_dirty` | `true` when the package folder has uncommitted changes (untracked files included), `false` when clean, `"unknown"` when git could not answer. With `true`, the commit alone does not identify the code; `code_sha256` does. |
| `code_sha256` | sha256 over every `.py` file of the package, in path order: for each file its path relative to the package folder, a NUL byte, then its bytes. Same algorithm in every tool, so two stamps with equal hashes ran the same Python code. Prompts, models and data files are not covered; tools record those separately (the toolkit's `prompt_sha256`, the image tool's model hashes, the RNG index fingerprint). |

Each tool computes its stamp once per process (`tool_stamp()`, cached), so a long run
reports the code it loaded rather than an edit made while it ran.

## Where each tool keeps it

| Tool | Function | Stamped into |
|---|---|---|
| Toolkit | `forensic_metascience_ai_toolkit.version.tool_stamp()` | `analysis_runs.provenance()["tools"]`, `agent._provenance()["tools"]` |
| Image analysis | `metascience_observatory_image_analysis.version.tool_stamp()` | the toolkit's run provenance (`tools`) |
| Copy-paste | `copy_paste_detector.provenance.tool_stamp()` | the toolkit's run provenance (`tools`) |
| RNG detector | `rngdetect.provenance.tool_stamp()` | every screening result, `provenance.tool` |
| Spectra | `spectra_analyzer.provenance.tool_stamp()` | not yet stamped into results |

`tools` in a toolkit run is a list: the detector that produced the findings first
(`role: "detector"`), then the toolkit that ran it (`role: "runner"`). A run the toolkit
produced itself has one entry, `role: "detector"`.

The older fields (`version`, `git_sha`, `git_dirty`, `code_fingerprint`) stay as they were,
for the readers that use them. In a copy-paste or image run, `git_sha` and `git_dirty` are
the toolkit's.

## From a run to the website

- `finding_tools.tools_for_paper(paper_dir, component)` reads the stamps of a paper's newest
  run (`image_forensics`, `copy_paste`, `rng` or `review`) and returns
  `{tools, run_id, run_at, source}`. Runs from before the stamp are described from what they
  recorded, nothing invented (its docstring lists the rules).
- The review webapp's "Add to website" (`webapp/lib/findingTools.ts`) passes that to the
  findings publisher in the website repo, which stores it in `publications.tools` and shows
  "Found by <tool> v<version> (commit …)" on the paper page and the range of versions on the
  project card. `python -m findings_publisher tools` backfilled the papers added before.
