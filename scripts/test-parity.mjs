#!/usr/bin/env node
/**
 * `pnpm test:parity [source ...]` (default: markdown emdash mixed)
 *
 * Builds each source into its own out dir (dist-<source>), runs conformance,
 * checks expected page statuses and the page assertions (head tags, rich
 * text, search; see assertPages in theme-tests.mjs), then compares every
 * source against the first:
 *   - model snapshots: each collection's mapped data, normalized
 *     (/_snapshot.json, see src/content/snapshot.route.ts);
 *   - pages: status, <title>, and <main> text without <aside>.
 * Removes the out dirs at the end. Never modifies source files. A source
 * other than Markdown reads a demo database seeded fresh for the run
 * (scripts/lib/demo-db.mjs), not ./data.db.
 */
import { runParity } from "@astronomic/theme-core/scripts/parity.mjs";
import { freshFixtures } from "./lib/demo-db.mjs";
import config from "./theme-tests.mjs";

const sources = process.argv.slice(2);
// No sources named: markdown, emdash and mixed.
await runParity(!sources.length || sources.some((s) => s !== "markdown") ? freshFixtures(config) : config);
