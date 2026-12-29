![Memory panel with assistant cards and a memory list](preview.svg)

## LLM Wiki + mem0 Long-Term Memory & Dot Project Assistant

- **Markdown LLM Wiki by default**: one local Markdown file per memory, no embeddings or Docker required; FTS5 full-text + `[[wikilink]]` graph + temporal RRF ranking, with optional hybrid vector sidecar.
- **Dot Global Project Assistant (dedicated sidebar slot)**: monitors watched DSH projects, surfaces compact progress reports (latest 3 by default with unread filter & scrollable expand), and supports **end-to-end SSE streaming cross-project Q&A** plus persona presets.
- **Interactive Knowledge Graph with Canvas Themes**: Canvas 2D force/cluster graph with relation-aware & click-expanded labels, plus instant **`Auto / Light / Dark Starfield`** canvas theme switching.
- **Topic Wiki, Governance & Provenance**: reconciles facts (`ADD / UPDATE / SUPERSEDE / SKIP`), compiles `topics/*.md` and `index.md`, audits `log.md`, runs Lint & Promote, and traces memories back to original turns.
- **Isolated Optional mem0 Backend & Mirror Fallback**: auto-discovers DSH bundled Python and falls back across fast PyPI mirrors (Tsinghua TUNA → Aliyun → PyPI); missing `mem0` deps never break Wiki and prompt guided install + embedding preflight on switch.
- **Three-Tier Scopes & Layered Personas/Instructions**: session / project / global isolation with hot-reloaded personas and instructions.

Compatible with DeepSeek Harness `0.3.x` and `0.4.0-rc.1`. Restart DeepSeek Harness after installing or upgrading.
