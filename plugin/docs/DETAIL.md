![Memory panel with assistant cards and a memory list](preview.svg)

## LLM Wiki + mem0 Long-Term Memory

- **Markdown LLM Wiki by default**: one Markdown file per memory, no embeddings or Docker required; FTS5 full-text + wikilink graph + temporal ranking.
- **Topic wiki & reconciliation**: merges similar facts (`ADD / UPDATE / SUPERSEDE / SKIP`), compiles `topics/*.md` and `index.md`, and keeps an audit trail in `log.md`.
- **Transcript provenance**: trace any memory back to the original turn; run knowledge lint and promote session insights into project/global knowledge.
- **Optional mem0 backend**: switch to mem0 + local Qdrant anytime under Settings → Storage (single-writer lock applies only to mem0).
- **Three-tier scopes & personas**: session / project / global isolation with layered personas and instructions.

Restart DeepSeek Harness after installing or upgrading.
