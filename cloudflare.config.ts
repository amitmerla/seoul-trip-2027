import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "seoul-trip-2027",
		compatibilityDate: "2026-11-23",
		entrypoint,
		// Only /api/* runs the Worker; every other path is served from static files.
		assets: { runWorkerFirst: ["/api/*"], notFoundHandling: "404-page" },
		env: {
			// Created automatically by `cf deploy` the first time.
			DB: bindings.d1({ name: "seoul-trip-db" }),
			// Password needed to add, edit or delete events.
			EDIT_PASSWORD: bindings.secret(),
		},
	},
});
