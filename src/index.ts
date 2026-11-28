import { env } from "cloudflare:workers";
import seed from "./seed.json";

const KINDS = ["", "night", "kpop", "food"] as const;
const LINK_TYPES = ["map", "book"] as const;
const DAYS = 8;

type Link = { label: string; url: string; type: (typeof LINK_TYPES)[number] };
type EventInput = {
	day: number;
	start_time: string;
	end_time: string;
	kind: (typeof KINDS)[number];
	tags: string[];
	title: string;
	description: string;
	address_label: string;
	address: string;
	address_ko: string;
	transit: string;
	links: Link[];
};
type EventRow = Omit<EventInput, "tags" | "links"> & { id: number; tags: string; links: string };

const COLUMNS = [
	"day",
	"start_time",
	"end_time",
	"kind",
	"tags",
	"title",
	"description",
	"address_label",
	"address",
	"address_ko",
	"transit",
	"links",
] as const;

// ---------- database setup (runs once per isolate) ----------

let ready: Promise<void> | undefined;

function ensureDb(): Promise<void> {
	ready ??= setup().catch((err) => {
		ready = undefined;
		throw err;
	});
	return ready;
}

async function setup() {
	const db = env.DB;
	await db.batch([
		db.prepare(`CREATE TABLE IF NOT EXISTS events (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			day INTEGER NOT NULL,
			start_time TEXT NOT NULL DEFAULT '',
			end_time TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL DEFAULT '',
			tags TEXT NOT NULL DEFAULT '[]',
			title TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			address_label TEXT NOT NULL DEFAULT '',
			address TEXT NOT NULL DEFAULT '',
			address_ko TEXT NOT NULL DEFAULT '',
			transit TEXT NOT NULL DEFAULT '',
			links TEXT NOT NULL DEFAULT '[]',
			created_at TEXT NOT NULL DEFAULT (datetime('now')),
			updated_at TEXT NOT NULL DEFAULT (datetime('now'))
		)`),
		db.prepare(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`),
	]);

	// Seed the original itinerary exactly once, so deleting every event never re-seeds.
	const claimed = await db
		.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('seeded', datetime('now'))`)
		.run();
	if (claimed.meta.changes === 1) {
		await db.batch((seed as EventInput[]).map((e) => insertStmt(e)));
	}
}

function insertStmt(e: EventInput) {
	return env.DB.prepare(
		`INSERT INTO events (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`,
	).bind(...toValues(e));
}

function toValues(e: EventInput) {
	return COLUMNS.map((c) =>
		c === "tags" || c === "links" ? JSON.stringify(e[c]) : (e[c] as string | number),
	);
}

function fromRow(r: EventRow) {
	return { ...r, tags: JSON.parse(r.tags) as string[], links: JSON.parse(r.links) as Link[] };
}

// ---------- validation ----------

class BadRequest extends Error {}

function str(v: unknown, field: string, max: number, required = false): string {
	if (v == null) v = "";
	if (typeof v !== "string") throw new BadRequest(`${field} must be text`);
	const s = v.trim();
	if (required && !s) throw new BadRequest(`${field} is required`);
	if (s.length > max) throw new BadRequest(`${field} is too long (max ${max})`);
	return s;
}

function time(v: unknown, field: string): string {
	const s = str(v, field, 5);
	if (s && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new BadRequest(`${field} must be HH:MM`);
	return s;
}

function validate(body: unknown): EventInput {
	if (!body || typeof body !== "object") throw new BadRequest("Body must be a JSON object");
	const b = body as Record<string, unknown>;

	const day = Number(b.day);
	if (!Number.isInteger(day) || day < 1 || day > DAYS) throw new BadRequest(`day must be 1-${DAYS}`);

	const kind = (b.kind ?? "") as EventInput["kind"];
	if (!KINDS.includes(kind)) throw new BadRequest(`kind must be one of: ${KINDS.join(", ") || "''"}`);

	const rawTags = b.tags ?? [];
	if (!Array.isArray(rawTags) || rawTags.length > 10) throw new BadRequest("tags must be a list of up to 10");
	const tags = [...new Set(rawTags.map((t, i) => str(t, `tags[${i}]`, 40)).filter(Boolean))];

	const rawLinks = b.links ?? [];
	if (!Array.isArray(rawLinks) || rawLinks.length > 10) throw new BadRequest("links must be a list of up to 10");
	const links = rawLinks.map((l, i): Link => {
		const o = (l ?? {}) as Record<string, unknown>;
		const url = str(o.url, `links[${i}].url`, 1000, true);
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			throw new BadRequest(`links[${i}].url is not a valid URL`);
		}
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
			throw new BadRequest(`links[${i}].url must start with http(s)://`);
		const type = (o.type ?? "book") as Link["type"];
		if (!LINK_TYPES.includes(type)) throw new BadRequest(`links[${i}].type must be map or book`);
		return { url, type, label: str(o.label, `links[${i}].label`, 80, true) };
	});

	return {
		day,
		start_time: time(b.start_time, "start_time"),
		end_time: time(b.end_time, "end_time"),
		kind,
		tags,
		title: str(b.title, "title", 200, true),
		description: str(b.description, "description", 2000),
		address_label: str(b.address_label, "address_label", 100),
		address: str(b.address, "address", 300),
		address_ko: str(b.address_ko, "address_ko", 300),
		transit: str(b.transit, "transit", 500),
		links,
	};
}

// ---------- auth ----------

function authorized(req: Request): boolean {
	const expected = env.EDIT_PASSWORD;
	if (!expected) return false;
	const given = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
	const a = new TextEncoder().encode(given);
	const b = new TextEncoder().encode(expected);
	if (a.byteLength !== b.byteLength) return false;
	return crypto.subtle.timingSafeEqual(a, b);
}

// ---------- routing ----------

const json = (data: unknown, status = 200) =>
	Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function readBody(req: Request) {
	try {
		return await req.json();
	} catch {
		throw new BadRequest("Body must be valid JSON");
	}
}

async function getEvent(id: number) {
	const row = await env.DB.prepare(`SELECT * FROM events WHERE id = ?`).bind(id).first<EventRow>();
	return row ? fromRow(row) : null;
}

async function handleApi(req: Request, url: URL): Promise<Response> {
	const path = url.pathname.replace(/\/+$/, "");
	const method = req.method;

	if (path === "/api/auth" && method === "POST") {
		return authorized(req) ? json({ ok: true }) : json({ error: "Wrong password" }, 401);
	}

	await ensureDb();

	if (path === "/api/events" && method === "GET") {
		const { results } = await env.DB.prepare(
			`SELECT * FROM events ORDER BY day, start_time = '', start_time, id`,
		).all<EventRow>();
		return json(results.map(fromRow));
	}

	const idMatch = path.match(/^\/api\/events\/(\d+)$/);
	if (path !== "/api/events" && !idMatch) return json({ error: "Not found" }, 404);
	if (method === "GET" && idMatch) {
		const ev = await getEvent(Number(idMatch[1]));
		return ev ? json(ev) : json({ error: "Not found" }, 404);
	}

	// Everything below changes data.
	if (!authorized(req)) return json({ error: "Wrong or missing edit password" }, 401);

	if (path === "/api/events" && method === "POST") {
		const input = validate(await readBody(req));
		const row = await insertStmt(input).run();
		return json(await getEvent(Number(row.meta.last_row_id)), 201);
	}

	if (idMatch) {
		const id = Number(idMatch[1]);
		if (method === "PUT") {
			const input = validate(await readBody(req));
			const res = await env.DB.prepare(
				`UPDATE events SET ${COLUMNS.map((c) => `${c} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`,
			)
				.bind(...toValues(input), id)
				.run();
			if (res.meta.changes === 0) return json({ error: "Not found" }, 404);
			return json(await getEvent(id));
		}
		if (method === "DELETE") {
			const res = await env.DB.prepare(`DELETE FROM events WHERE id = ?`).bind(id).run();
			if (res.meta.changes === 0) return json({ error: "Not found" }, 404);
			return json({ ok: true });
		}
	}

	return json({ error: "Method not allowed" }, 405);
}

export default {
	async fetch(req) {
		const url = new URL(req.url);
		if (url.pathname.startsWith("/api/")) {
			try {
				return await handleApi(req, url);
			} catch (err) {
				if (err instanceof BadRequest) return json({ error: err.message }, 400);
				console.error(err);
				return json({ error: "Server error" }, 500);
			}
		}
		// Static files are served before the Worker runs; anything reaching here is unknown.
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler;
