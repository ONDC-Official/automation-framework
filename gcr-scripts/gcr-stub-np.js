#!/usr/bin/env node
/*
 * Stub network participant for trying the GCR compliance page locally.
 *
 *   node gcr-scripts/gcr-stub-np.js seller        a seller app: ACKs GCR's calls, answers a
 *                                             full-catalogue search with on_search
 *   node gcr-scripts/gcr-stub-np.js buyer         a buyer app: ACKs GCR's on_search pages
 *
 *   --port 5020            where it listens (subscriber URL: http://host.docker.internal:<port>)
 *   --api <url>            workbench api-service (default http://workbench.localhost/api-service)
 *   --domain ONDC:RET12 --version 1.2.5   (default: what the local ONIX build serves)
 *
 * Calls the stub does not make by itself are triggered over HTTP:
 *   POST /_stub/search      buyer: {tags?, bppId?, providerId?, noCity?, transactionId?}
 *   POST /_stub/on_search   seller: {bapId?, incremental?, providers?, invalid?, unsolicited?}  (on the last search's transaction;
 *                           unsolicited: with its own message_id instead of the search's)
 *   POST /_stub/pull        seller: {url, city?, domain?}  signed on-demand pull request to the GCR (S3)
 *   POST /_stub/send        either: {action, message? or errors?, context?}  any call, on the last transaction seen
 *   POST /_stub/config      {autoReply: false} stops the seller answering searches by itself;
 *                           {subscriberUrl} changes the URL it calls itself (any path prefix works)
 *   GET  /_stub/log         every call received, with the headers that matter for GCR
 *
 * It signs with the local ONIX key (.local/onix-keys.json): the local registry stub
 * answers every lookup with that key, so the workbench accepts it for any subscriber ID.
 * Payloads come from the GCR flows' own helper lib and the domain's template, so they
 * match what the flows expect.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const argv = process.argv.slice(2);
const role = argv[0];
if (role !== "seller" && role !== "buyer") {
	console.error("usage: node gcr-scripts/gcr-stub-np.js <seller|buyer> [--port n] [--api url] [--domain d] [--version v]");
	process.exit(1);
}
const opt = (name, fallback) => {
	const i = argv.indexOf(`--${name}`);
	return i > 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const PORT = Number(opt("port", role === "seller" ? 5020 : 5021));
const API = opt("api", "http://workbench.localhost/api-service").replace(/\/+$/, "");
// The domain/version the local ONIX api-service serves (npm run onix:use).
const served = (() => {
	try {
		return JSON.parse(fs.readFileSync(path.join(ROOT, "automation-api-service-generator/build-output/.workbench-spec.json"), "utf8"));
	} catch {
		return {};
	}
})();
const DOMAIN = opt("domain", served.domain || "ONDC:RET10");
const VERSION = opt("version", served.version || "1.2.5");
const SUBSCRIBER_ID = `gcr-stub-${role}.localhost`;
let SUBSCRIBER_URL = opt("url", `http://host.docker.internal:${PORT}`);
// A seller NP calls the workbench's buyer endpoint, and the other way round.
const WORKBENCH = `${API}/${DOMAIN}/${VERSION}/${role === "seller" ? "buyer" : "seller"}`;

// -- payloads: the flows' helper lib, with this domain's template -------------------
const { helperLibSource } = require(path.join(ROOT, "automation-specifications", "gcr-flows", "build.js"));
const lib = new Function(
	helperLibSource() +
		"\nreturn { gcrSelect, gcrIntent, gcrSampleSearch, gcrCatalog, gcrIncrementalCatalog, gcrNewProvider, gcrInvalidate };"
)();
lib.gcrSelect({ context: { domain: DOMAIN, core_version: VERSION } }); // throws for a domain GCR does not serve

// -- signing ------------------------------------------------------------------------
const keys = JSON.parse(fs.readFileSync(path.join(ROOT, ".local", "onix-keys.json"), "utf8"));
const privateKey = crypto.createPrivateKey({
	key: Buffer.concat([
		Buffer.from("302e020100300506032b657004220420", "hex"),
		Buffer.from(keys.signPrivate, "base64").subarray(0, 32),
	]),
	format: "der",
	type: "pkcs8",
});
function authHeader(body) {
	const created = Math.floor(Date.now() / 1000);
	const expires = created + 300;
	const digest = crypto.createHash("blake2b512").update(body).digest("base64");
	const signature = crypto
		.sign(null, Buffer.from(`(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${digest}`), privateKey)
		.toString("base64");
	return `Signature keyId="${SUBSCRIBER_ID}|${keys.ukid}|ed25519",algorithm="ed25519",created="${created}",expires="${expires}",headers="(created) (expires) digest",signature="${signature}"`;
}

async function send(action, payload) {
	const body = JSON.stringify(payload);
	const res = await fetch(`${WORKBENCH}/${action}`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: authHeader(body) },
		body,
	});
	const text = await res.text();
	console.log(`[stub] -> ${action} ${res.status} ${text.slice(0, 300)}`);
	let json;
	try {
		json = JSON.parse(text);
	} catch {}
	return { status: res.status, body: json ?? text };
}

const baseContext = (action, extra) => ({
	domain: DOMAIN,
	country: "IND",
	city: "std:080",
	action,
	core_version: VERSION,
	transaction_id: crypto.randomUUID(),
	message_id: crypto.randomUUID(),
	timestamp: new Date().toISOString(),
	ttl: "PT30S",
	...extra,
});

// -- what the stub sends --------------------------------------------------------------
let lastSearch; // seller: context of the last search GCR sent
let lastContext; // context of the last call received or sent
let autoReply = true;

// Any call on the last transaction seen. `context` overrides fields; null removes one.
function sendRaw(o) {
	if (!lastContext) throw new Error("no transaction yet");
	const context = {
		...lastContext,
		action: o.action,
		message_id: crypto.randomUUID(),
		timestamp: new Date().toISOString(),
		...(role === "seller" ? { bpp_id: SUBSCRIBER_ID, bpp_uri: SUBSCRIBER_URL } : { bap_id: SUBSCRIBER_ID, bap_uri: SUBSCRIBER_URL }),
		...(o.context || {}),
	};
	for (const key of Object.keys(context)) if (context[key] === null) delete context[key];
	// a catalog_rejection carries its errors where the domain's spec puts them, maybe at the top
	return send(o.action, { context, ...(o.message !== undefined && { message: o.message }), ...(o.errors && { errors: o.errors }) });
}

function sellerOnSearch(o = {}) {
	if (!lastSearch) throw new Error("no search received yet");
	const context = {
		...lastSearch,
		action: "on_search",
		bpp_id: SUBSCRIBER_ID,
		bpp_uri: SUBSCRIBER_URL,
		timestamp: new Date().toISOString(),
	};
	if (o.bapId) context.bap_id = o.bapId;
	if (o.unsolicited) context.message_id = crypto.randomUUID(); // not a reply to the search
	if (o.incremental || o.newProvider) context.city = "*"; // incremental updates are not tied to a city
	const message = o.newProvider
		? { catalog: { "bpp/providers": [lib.gcrNewProvider(o.newProvider)] } }
		: o.incremental
			? lib.gcrIncrementalCatalog("P1")
			: lib.gcrCatalog(o.providers || ["P1"]);
	if (o.invalid) lib.gcrInvalidate(message); // drops a field the domain's L1 requires, for S7
	return send("on_search", { context, message });
}

function buyerSearch(o = {}) {
	const context = baseContext("search", { bap_id: SUBSCRIBER_ID, bap_uri: SUBSCRIBER_URL });
	if (o.transactionId) context.transaction_id = o.transactionId;
	if (o.bppId) context.bpp_id = o.bppId;
	if (o.noCity) delete context.city;
	if ((o.tags || []).some((t) => t.code === "catalog_inc")) context.city = "*";
	// A buyer app's search in this domain; feature discovery is payment terms and features only.
	const message = o.noCity ? lib.gcrIntent(o.tags) : lib.gcrSampleSearch(o.tags);
	if (o.noCity) message.intent.payment["@ondc/org/buyer_app_finder_fee_amount"] = "3";
	if (o.providerId) message.intent.provider = { id: o.providerId };
	lastContext = context;
	return send("search", { context, message });
}

// -- server -------------------------------------------------------------------------
const log = [];
const readBody = (req) =>
	new Promise((resolve, reject) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
const reply = (res, status, data) => {
	res.writeHead(status, { "content-type": "application/json" });
	res.end(JSON.stringify(data));
};

http
	.createServer(async (req, res) => {
		const url = req.url.split("?")[0].replace(/\/+$/, "");
		try {
			const raw = await readBody(req);
			if (url === "/_stub/log") return reply(res, 200, log);
			if (url === "/_stub/config") {
				const o = JSON.parse(raw.toString() || "{}");
				if (typeof o.autoReply === "boolean") autoReply = o.autoReply;
				if (o.subscriberUrl) SUBSCRIBER_URL = o.subscriberUrl;
				return reply(res, 200, { autoReply, subscriberUrl: SUBSCRIBER_URL, domain: DOMAIN, version: VERSION });
			}
			if (url === "/_stub/pull") {
				const o = JSON.parse(raw.toString());
				const body = JSON.stringify({ city: o.city || ["std:080"], domain: o.domain || DOMAIN });
				const r = await fetch(o.url, {
					method: "POST",
					headers: { "content-type": "application/json", authorization: authHeader(body) },
					body,
				});
				const text = await r.text();
				console.log(`[stub] -> pull ${r.status} ${text.slice(0, 300)}`);
				return reply(res, r.ok ? 200 : 502, { status: r.status, body: text });
			}
			if (url === "/_stub/send") return reply(res, 200, await sendRaw(JSON.parse(raw.toString())));
			if (url === "/_stub/search" || url === "/_stub/on_search") {
				const o = raw.length ? JSON.parse(raw.toString()) : {};
				return reply(res, 200, await (url.endsWith("on_search") ? sellerOnSearch(o) : buyerSearch(o)));
			}
			if (req.method !== "POST") return reply(res, 404, { error: "not found" });

			const gzip = /gzip/i.test(req.headers["content-encoding"] || "");
			const payload = JSON.parse((gzip ? zlib.gunzipSync(raw) : raw).toString());
			const action = url.split("/").pop();
			const entry = {
				action,
				at: new Date().toISOString(),
				gzip,
				authorization: Boolean(req.headers.authorization),
				gatewayAuthorization: Boolean(req.headers["x-gateway-authorization"]),
				cookie: req.headers.cookie ? "present" : "absent",
				context: payload.context,
				providers: (payload.message?.catalog?.["bpp/providers"] || []).map((p) => p.id),
			};
			log.push(entry);
			lastContext = payload.context;
			console.log(`[stub] <- ${action} gzip=${gzip} auth=${entry.authorization} gateway-auth=${entry.gatewayAuthorization} bap_id=${payload.context?.bap_id} txn=${payload.context?.transaction_id}`);
			reply(res, 200, { message: { ack: { status: "ACK" } } });

			if (role === "seller" && action === "search") {
				lastSearch = payload.context;
				// A plain full-catalogue search is answered straight away; anything
				// else (subscriptions, buyer-specific catalogues) is sent on request.
				if (autoReply && !payload.message?.intent?.tags) setTimeout(() => sellerOnSearch().catch((e) => console.error("[stub]", e.message)), 500);
			}
		} catch (e) {
			console.error("[stub]", e.message);
			reply(res, 500, { error: e.message });
		}
	})
	.listen(PORT, () => {
		console.log(`[stub] ${role} app ${SUBSCRIBER_ID} (${DOMAIN} ${VERSION})`);
		console.log(`[stub] subscriber URL for the page: ${SUBSCRIBER_URL}`);
		console.log(`[stub] calls the workbench at ${WORKBENCH}`);
	});
