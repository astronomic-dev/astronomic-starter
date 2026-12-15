/**
 * The demo database: seed/seed.json (the EmDash schema and demo content) loaded into a SQLite file, with the demo photos.
 *
 * The demo photos live in content/media/ (shared with the Markdown source), and an EmDash seed only downloads `$media`
 * from public URLs, so seed.json holds ready media values that point at `uploads/demo/...`. `seedDemo(db)`:
 *   1. copies content/media/** to uploads/demo/** (the storage keys seed.json uses),
 *   2. runs `emdash seed seed/seed.json` into `db`,
 *   3. adds each demo photo to the media library,
 *   4. sets the posts' publish dates from seed/dates.json (`{ slug: ISO time }`), when it exists. An EmDash seed
 *      publishes every entry at the time it runs, and the Markdown posts in content/ have fixed dates: the content
 *      tests compare the two sources, dates included.
 *
 * Steps 3 and 4 write EmDash's internal tables directly: `media`, and `published_at` and `created_at` in `ec_posts`.
 * Written for EmDash 1.1.0, checked against 1.7.1; check this file when you upgrade EmDash. Needs Node 22.5+
 * (`node:sqlite`).
 *
 * `useFreshDemoDatabase()` is for the test runners: it seeds a new database in a temp folder and points EmDash at it
 * (EMDASH_DATABASE_URL, which the builds and servers inherit), so a run never reads an older ./data.db and works in a
 * copy that has none. The folder is removed when the process exits.
 *
 * `freshFixtures(config)` does the same for a test config with test-only content (`fixtures`): the fresh database also
 * gets the fixtures' seed.json, published.json and seo.json, their `storage/` files go into uploads/ for the run, and
 * the config it returns names a copy of the fixtures with only their Markdown and images. The test harness copies
 * ./data.db for a fixtures folder that has a seed.json, which would bring back an older database (or none); with the
 * copy, it places the Markdown files and leaves EmDash on the fresh one.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const uploads = join(cwd, "uploads");
const emdash = join(cwd, "node_modules/.bin/emdash");

/** Removes the demo photos from uploads/. */
export function removeDemoImages() {
	rmSync(join(uploads, "demo"), { recursive: true, force: true });
}

/** Runs `emdash seed <seed>` into the SQLite file `db`. Throws on failure. */
function emdashSeed(seed, db, { quiet }) {
	const seeded = spawnSync(emdash, ["seed", seed, "--database", db, "--uploads-dir", uploads], {
		cwd,
		stdio: quiet ? ["ignore", "ignore", "inherit"] : "inherit",
	});
	if (seeded.status !== 0) throw new Error(`emdash seed ${seed} failed (exit ${seeded.status ?? "signal"}).`);
}

/** Seeds the demo content into the SQLite file `db` (which must not hold content yet). Returns the counts. Throws on failure. */
export function seedDemo(db, { quiet = false } = {}) {
	// 1. Demo photos, at the storage keys seed.json uses ("demo/<path under content/media>").
	cpSync(join(cwd, "content/media"), join(uploads, "demo"), { recursive: true, filter: (src) => !src.endsWith(".md") });

	// 2. Schema and content.
	emdashSeed("seed/seed.json", db, { quiet });

	// 3. Media library rows for the photos the content uses.
	const seed = JSON.parse(readFileSync(join(cwd, "seed/seed.json"), "utf8"));
	const media = new Map();
	(function walk(value) {
		if (Array.isArray(value)) return value.forEach(walk);
		if (!value || typeof value !== "object") return;
		if (value.provider === "local" && typeof value.meta?.storageKey === "string") media.set(value.id, value);
		Object.values(value).forEach(walk);
	})(seed.content);
	const datesFile = join(cwd, "seed/dates.json");
	const dates = existsSync(datesFile) ? JSON.parse(readFileSync(datesFile, "utf8")) : {};
	const sqlite = new DatabaseSync(db);
	try {
		const insert = sqlite.prepare(
			`INSERT OR IGNORE INTO media (id, filename, mime_type, size, width, height, alt, storage_key, status, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
		);
		const now = new Date().toISOString();
		for (const m of media.values()) {
			const file = join(uploads, m.meta.storageKey);
			if (!existsSync(file)) throw new Error(`Missing demo photo: ${m.meta.storageKey}`);
			insert.run(m.id, m.filename, m.mimeType, statSync(file).size, m.width ?? null, m.height ?? null, m.alt ?? null, m.meta.storageKey, now);
		}

		// 4. Publish dates.
		const setDate = sqlite.prepare("UPDATE ec_posts SET published_at = ?, created_at = ? WHERE slug = ?");
		for (const [slug, date] of Object.entries(dates)) {
			if (Number.isNaN(Date.parse(date))) throw new Error(`seed/dates.json: "${slug}": "${date}" is not a time`);
			if (setDate.run(date, date, slug).changes !== 1) throw new Error(`seed/dates.json: no post "${slug}" after seeding`);
		}
	} finally {
		sqlite.close();
	}
	return { media: media.size, dates: Object.keys(dates).length };
}

/** Makes a temp folder that is removed when the process exits. */
function tempFolder(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** Seeds a new demo database in a temp folder and points EmDash at it for this process and its children. Returns its path. */
export function useFreshDemoDatabase() {
	const db = join(tempFolder("starter-demo-db-"), "data.db");
	console.log(`Seeding a fresh demo database (${db}) from seed/seed.json`);
	seedDemo(db, { quiet: true });
	process.env.EMDASH_DATABASE_URL = `file:${db}`;
	return db;
}

/** Each `[collection, slug, value, row id]` of a fixture JSON file (`{ collection: { slug: value } }`), checked against the seeded rows. */
function fixtureRows(sqlite, file) {
	const name = file.split(/[\\/]/).pop();
	const rows = [];
	for (const [collection, entries] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
		if (!/^[a-z][a-z0-9_]*$/.test(collection)) throw new Error(`${name}: bad collection name "${collection}"`);
		for (const [slug, value] of Object.entries(entries)) {
			const row = sqlite.prepare(`SELECT id FROM ec_${collection} WHERE slug = ?`).get(slug);
			if (!row) throw new Error(`${name}: no ${collection} entry "${slug}" after seeding`);
			rows.push([collection, slug, value, row.id]);
		}
	}
	return rows;
}

/** The fixtures' seed.json, published.json (`{ collection: { slug: time } }`) and seo.json (`{ collection: { slug: { noIndex, title, ... } } }`) applied to `db`. */
function applyFixtures(db, dir) {
	const seed = join(dir, "seed.json");
	if (existsSync(seed)) emdashSeed(seed, db, { quiet: true });
	const published = join(dir, "published.json");
	const seo = join(dir, "seo.json");
	const sqlite = new DatabaseSync(db);
	try {
		if (existsSync(published)) {
			for (const [collection, slug, when, id] of fixtureRows(sqlite, published)) {
				if (typeof when !== "string" || Number.isNaN(Date.parse(when))) throw new Error(`published.json: ${collection} "${slug}": "${when}" is not a time`);
				sqlite.prepare(`UPDATE ec_${collection} SET published_at = ? WHERE id = ?`).run(new Date(when).toISOString(), id);
			}
		}
		if (existsSync(seo)) {
			for (const [collection, , f, id] of fixtureRows(sqlite, seo))
				sqlite
					.prepare(
						`INSERT OR REPLACE INTO _emdash_seo (collection, content_id, seo_title, seo_description, seo_image, seo_canonical, seo_no_index) VALUES (?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(collection, id, f.title ?? null, f.description ?? null, f.image ?? null, f.canonical ?? null, f.noIndex ? 1 : 0);
		}
	} finally {
		sqlite.close();
	}
}

/** Copies each file of the fixtures' `storage/` into uploads/ (EmDash's local storage) at the same path, and removes the copies (and the folders it made) when the process exits. */
function placeFixtureUploads(dir) {
	const from = join(dir, "storage");
	if (!existsSync(from)) return;
	const placed = [];
	const madeDirs = [];
	const mkdirs = (dir) => {
		if (existsSync(dir)) return;
		mkdirs(dirname(dir));
		mkdirSync(dir);
		madeDirs.push(dir);
	};
	process.on("exit", () => {
		for (const file of placed) rmSync(file, { force: true });
		for (const dir of madeDirs.reverse()) rmSync(dir, { recursive: true, force: true });
	});
	for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const src = join(entry.parentPath, entry.name);
		const dest = join(uploads, relative(from, src));
		if (existsSync(dest)) throw new Error(`Fixture upload ${dest} is already there: remove it (a run was stopped hard).`);
		mkdirs(dirname(dest));
		copyFileSync(src, dest);
		placed.push(dest);
	}
}

/**
 * For a test config with `fixtures`: a fresh demo database with the fixtures applied (see the top of this file), and
 * the config with `fixtures` pointing at a copy of their Markdown and images only. Without a fixtures folder, a plain
 * fresh database and the config as it is.
 */
export function freshFixtures(config) {
	const db = useFreshDemoDatabase();
	const from = config.fixtures instanceof URL ? fileURLToPath(config.fixtures) : config.fixtures;
	if (!from || !existsSync(from)) return config;
	applyFixtures(db, from);
	placeFixtureUploads(from);
	const dir = join(tempFolder("starter-fixtures-"), "markdown");
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		if (entry.isDirectory() && entry.name !== "storage") cpSync(join(from, entry.name), join(dir, entry.name), { recursive: true });
	}
	return { ...config, fixtures: dir };
}
