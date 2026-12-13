#!/usr/bin/env node
/**
 * `pnpm seed:emdash [--reset]`
 *
 * Loads seed/seed.json (the EmDash schema and demo content) into ./data.db, with the demo photos, then sets each
 * post's publish date from seed/dates.json. The steps are in scripts/lib/demo-db.mjs, which the content tests use
 * too (they seed a fresh database of their own, so they never read this one).
 *
 * --reset deletes data.db and uploads/demo first. Without it, the script stops if data.db exists.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { removeDemoImages, seedDemo } from "./lib/demo-db.mjs";

const db = join(fileURLToPath(new URL("../", import.meta.url)), "data.db");

if (existsSync(db)) {
	if (!process.argv.includes("--reset")) {
		console.error("data.db exists. Run with --reset to replace it (this deletes its content).");
		process.exit(1);
	}
	for (const suffix of ["", "-wal", "-shm"]) rmSync(`${db}${suffix}`, { force: true });
	removeDemoImages();
}

try {
	const { media, dates } = seedDemo(db);
	console.log(`\nDemo photos: ${media}. Publish dates: ${dates}.`);
} catch (err) {
	console.error(err.message);
	process.exit(1);
}
