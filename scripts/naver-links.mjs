// One-off: switch Google Maps links to Naver Map, in seed.json and/or the live database.
//   node scripts/naver-links.mjs seed
//   EDIT_PASSWORD=... node scripts/naver-links.mjs live https://seoul-trip-2027.amitmerla.workers.dev
import fs from "node:fs";

// Korean place names Naver Map finds reliably, keyed by the old Google search text.
const KOREAN = {
	"Myeongdong Shopping Street Seoul": "명동거리",
	"E-Land Cruise Yeouido Seoul": "이랜드크루즈",
	"Gyeongbokgung Palace Seoul": "경복궁",
	"Tosokchon Samgyetang Seoul": "토속촌삼계탕",
	"Bukchon Hanok Village Seoul": "북촌한옥마을",
	"Luxury Su Noraebang Hongdae": "럭셔리수노래방 홍대",
	"Starfield Library COEX Seoul": "별마당도서관",
	"CJ ENM Center Sangam": "CJ ENM 센터",
	"Maple Tree House Seoul": "단풍나무집 압구정",
	"Dongdaemun Design Plaza DDP": "동대문디자인플라자",
	"HiKR Ground Seoul": "하이커그라운드",
	"Hongdae Shopping Street": "홍대거리",
	"Hongdae Busking Street": "홍대 걷고싶은거리",
	"The Hyundai Seoul": "더현대서울",
	"N Seoul Tower": "N서울타워",
	"Seongsu-dong Seoul": "성수동",
	"Gwangjang Market Seoul": "광장시장",
	"Spa Lei Seoul": "스파레이",
};
const LABEL = "📍 הצג ב-Naver Map";
const naverUrl = (q) => "https://map.naver.com/p/search/" + encodeURIComponent(q);

function convert(e) {
	let changed = false;
	const links = e.links.map((l) => {
		let u;
		try { u = new URL(l.url); } catch { return l; }
		if (!/(^|\.)google\.[a-z.]+$/.test(u.hostname) || !(u.pathname.startsWith("/maps") || u.hostname.startsWith("maps."))) return l;
		const q = (u.searchParams.get("q") || "").trim();
		const query = KOREAN[q] || e.address_ko || q || e.title;
		changed = true;
		return { ...l, type: "map", url: naverUrl(query), label: l.label === "📍 הצג במפה" ? LABEL : l.label };
	});
	return changed ? { ...e, links } : null;
}

const [mode, base] = process.argv.slice(2);
if (mode === "seed") {
	const path = new URL("../src/seed.json", import.meta.url);
	const events = JSON.parse(fs.readFileSync(path, "utf8"));
	let n = 0;
	const out = events.map((e) => { const c = convert(e); if (c) n++; return c || e; });
	fs.writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
	console.log(`seed: updated ${n} events`);
} else if (mode === "live") {
	const pw = process.env.EDIT_PASSWORD;
	if (!base || !pw) throw new Error("need base URL and EDIT_PASSWORD");
	const events = await (await fetch(base + "/api/events")).json();
	for (const e of events) {
		const c = convert(e);
		if (!c) continue;
		const res = await fetch(`${base}/api/events/${e.id}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json", Authorization: "Bearer " + pw },
			body: JSON.stringify(c),
		});
		console.log(e.id, res.status, res.ok ? c.links.filter((l) => l.type === "map").map((l) => decodeURIComponent(l.url.split("/search/")[1])).join(", ") : await res.text());
	}
} else {
	console.log("usage: seed | live <base-url>");
}
