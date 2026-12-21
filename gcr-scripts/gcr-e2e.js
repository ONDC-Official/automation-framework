#!/usr/bin/env node
/*
 * Runs the GCR compliance cases end to end against the stub NPs, through the local
 * workbench (npm run dev must be up, and `npm run gcr:push` done).
 *
 *   node gcr-scripts/gcr-e2e.js                 every case, seller then buyer
 *   node gcr-scripts/gcr-e2e.js seller          one role
 *   node gcr-scripts/gcr-e2e.js S5 B8a          chosen cases
 *
 * The domain/version is the one the local ONIX build serves (npm run onix:use), or
 * GCR_DOMAIN / GCR_VERSION. One ONIX build serves one domain/version, so checking another
 * domain means switching the build and running this again.
 *
 * Starts gcr-scripts/gcr-stub-np.js for each role unless one is already listening.
 */
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const BACKEND = process.env.BACKEND_URL || "http://localhost:4000";
const served = (() => {
	try {
		return JSON.parse(fs.readFileSync(path.join(__dirname, "../automation-api-service-generator/build-output/.workbench-spec.json"), "utf8"));
	} catch {
		return {};
	}
})();
const DOMAIN = process.env.GCR_DOMAIN || served.domain || "ONDC:RET10";
const VERSION = process.env.GCR_VERSION || served.version || "1.2.5";
const STUB = { seller: 5020, buyer: 5021 };
const STEP_TIMEOUT_MS = 30000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, url, body) {
	const res = await fetch(url, {
		method,
		headers: body ? { "content-type": "application/json" } : undefined,
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await res.text();
	let data = text;
	try {
		data = JSON.parse(text);
	} catch {}
	if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
	return data;
}
const stub = (role, route, body) => http("POST", `http://localhost:${STUB[role]}/_stub/${route}`, body || {});
const portOpen = (port) =>
	new Promise((resolve) => {
		const s = net.connect(port, "127.0.0.1");
		s.once("connect", () => (s.destroy(), resolve(true)));
		s.once("error", () => resolve(false));
	});

// -- what the stub NP does at each of its steps ---------------------------------------
const tag = (code, key, value) => ({ code, list: [{ code: key, value }] });
const providerPath = (id) => `message.catalog.bpp/providers[?(@.id=='${id}')]`;
// catalog_rejection is the domain's: its errors go under message, or at the top where the
// domain's spec puts them there (the backend reads that from the deployed spec)
const rejection = (errors, at) =>
	at === "errors" ? { action: "catalog_rejection", errors } : { action: "catalog_rejection", message: { errors } };

const sellerSteps = (session) => ({
	on_search: () => stub("seller", "on_search"),
	// unsolicited: pushed on their own message_id, not as replies to the search
	on_search_buyer_specific: () => stub("seller", "on_search", { bapId: session.identity.testBuyerId, unsolicited: true }),
	on_search_inc: () => stub("seller", "on_search", { incremental: true, unsolicited: true }),
	on_search_inc_new_provider: () => stub("seller", "on_search", { incremental: true, newProvider: "P3", unsolicited: true }),
	on_search_invalid: () => stub("seller", "on_search", { invalid: true }),
});

const BUYER_SEARCH = {
	B2: { tags: [tag("catalog_inc", "mode", "start")] },
	B3: { tags: [tag("catalog_inc", "mode", "start")] },
	B6: { tags: [tag("catalog_full", "auto", "false")] },
	B7: { tags: [tag("catalog_full", "auto", "false")] },
	B8a: { tags: [tag("catalog_full", "auto", "true")] },
	B8b: { bppId: "GCR", providerId: "P1" },
	B9: { bppId: "GCR", tags: [tag("catalog_full", "auto", "true")] },
	B10: { noCity: true, tags: [tag("bap_features", "003", "yes")] },
};
const BUYER_REJECTION = {
	B4: [{ type: "PROVIDER-ERROR", code: "90003", message: "Provider has no locations", path: providerPath("P2") }],
};
const buyerSteps = (session, c, transactionId, rejectionAt) => {
	const search = () => {
		const o = { ...(BUYER_SEARCH[c.caseId] || {}), transactionId };
		if (o.bppId === "GCR") o.bppId = session.identity.gcrSubscriberId;
		return stub("buyer", "search", o);
	};
	return {
		search,
		search_inc: search,
		catalog_rejection: () => stub("buyer", "send", rejection(BUYER_REJECTION[c.caseId], rejectionAt)),
	};
};

// -- one case -------------------------------------------------------------------------
const ackOf = (step) => {
	const responses = step.payloads?.payloads || [];
	const last = responses[responses.length - 1]?.response;
	return last?.message?.ack?.status || (last?.error ? "NACK" : "");
};

async function runCase(session, c) {
	const role = session.role;
	const npOwner = role === "seller" ? "BPP" : "BAP";
	let transactionId = crypto.randomUUID();
	const npSteps = role === "seller" ? sellerSteps(session) : buyerSteps(session, c, transactionId, session.rejectionAt);
	const state = () =>
		http("GET", `${BACKEND}/flow/current-state?session_id=${session.sessionId}&transaction_id=${transactionId}`);

	if (c.trigger === "NP_PULL") {
		// the GCR picks the transaction of a pull it accepts
		const pulled = await stub("seller", "pull", { url: session.identity.pullUrl });
		transactionId = JSON.parse(pulled.body).transaction_id;
	} else {
		await http("POST", `${BACKEND}/flow/new`, {
			session_id: session.sessionId,
			transaction_id: transactionId,
			flow_id: c.flowId,
			inputs: { city_code: "std:080" },
		});
	}

	const acted = new Set();
	let sequence = [];
	let deadline = Date.now() + STEP_TIMEOUT_MS;
	while (Date.now() < deadline) {
		await sleep(700);
		try {
			sequence = (await state()).sequence || [];
		} catch (e) {
			// A flow the NP starts has no transaction until its first call arrives.
			if (role !== "buyer" || acted.has("search")) throw e;
			await npSteps.search();
			acted.add("search").add("search_inc");
			continue;
		}
		const next = sequence.find((s) => s.status !== "COMPLETE");
		if (!next) break;
		if (acted.has(next.actionId)) continue;
		if (next.owner === npOwner) {
			if (!npSteps[next.actionId]) throw new Error(`no stub action for step ${next.actionId}`);
			await npSteps[next.actionId]();
		} else if (next.status === "INPUT-REQUIRED") {
			await http("POST", `${BACKEND}/flow/proceed`, { session_id: session.sessionId, transaction_id: transactionId, inputs: {} });
		} else continue;
		acted.add(next.actionId);
		deadline = Date.now() + STEP_TIMEOUT_MS;
	}

	// An expectation left behind by a case that did not finish blocks the next one.
	if (role === "buyer")
		await http(
			"DELETE",
			`${BACKEND}/sessions/expectation?session_id=${session.sessionId}&subscriber_url=${encodeURIComponent(session.subscriberUrl)}`
		).catch(() => {});

	const steps = sequence.map((s) => `${s.actionId}:${s.status === "COMPLETE" ? ackOf(s) || "?" : s.status}`);
	const ok =
		sequence.length > 0 &&
		sequence.every((s) => s.status === "COMPLETE" && ackOf(s) === (s.actionId === "on_search_invalid" ? "NACK" : "ACK"));
	const firstError = sequence
		.filter((s) => s.actionId !== "on_search_invalid")
		.flatMap((s) => s.payloads?.payloads || [])
		.map((p) => p.response?.error?.message)
		.find(Boolean);
	return { ok, steps, transactionId, error: firstError };
}

async function main() {
	const args = process.argv.slice(2);
	const roles = ["seller", "buyer"].filter((r) => !args.length || args.includes(r) || args.some((a) => a[0].toLowerCase() === r[0]));
	const wanted = args.filter((a) => /^[SB]\d/i.test(a)).map((a) => a.toLowerCase());
	const children = [];
	let failed = 0;
	try {
		for (const role of roles) {
			if (!(await portOpen(STUB[role]))) {
				const stubArgs = [path.join(__dirname, "gcr-stub-np.js"), role, "--domain", DOMAIN, "--version", VERSION];
				children.push(spawn(process.execPath, stubArgs, { stdio: "ignore" }));
				for (let i = 0; i < 20 && !(await portOpen(STUB[role])); i++) await sleep(250);
			}
			// A fresh subscriber URL per run: what an earlier run left waiting on the
			// old one (the mock keeps an expectation for 5 minutes) cannot block this one.
			const subscriberUrl = `http://host.docker.internal:${STUB[role]}/${crypto.randomUUID().slice(0, 8)}`;
			const config = await stub(role, "config", { autoReply: false, subscriberUrl });
			if (config.domain !== DOMAIN || config.version !== VERSION)
				throw new Error(`the ${role} stub already listening on :${STUB[role]} serves ${config.domain} ${config.version}, not ${DOMAIN} ${VERSION}: stop it first`);
			const created = await http("POST", `${BACKEND}/gcr/sessions`, {
				domain: DOMAIN,
				version: VERSION,
				subscriberUrl,
				// the ID the stub signs with: it matches the on-demand pull (S3) to the session
				...(role === "seller" ? { subscriberId: "gcr-stub-seller.localhost" } : {}),
				role,
			});
			const session = await http("GET", `${BACKEND}/gcr/sessions/${created.sessionId}`);
			// where this domain's catalog_rejection carries its errors, from its deployed spec
			const { catalogRejectionErrors = {} } = await http("GET", `${BACKEND}/gcr/domains`);
			session.rejectionAt = catalogRejectionErrors[`${DOMAIN}@${VERSION}`];
			console.log(`\n${role} session ${session.sessionId} (${DOMAIN} ${VERSION})`);
			for (const c of session.cases) {
				if (wanted.length && !wanted.includes(c.caseId.toLowerCase())) continue;
				let result;
				try {
					result = await runCase(session, c);
				} catch (e) {
					result = { ok: false, steps: [], error: e.message };
				}
				if (!result.ok) failed++;
				console.log(`${result.ok ? "PASS" : "FAIL"}  ${c.caseId.padEnd(4)} ${result.steps.join("  ")}`);
				if (!result.ok && result.error) console.log(`        ${String(result.error).replace(/\s+/g, " ").slice(0, 400)}`);
			}
			// The verdict the page shows. A partial run cannot be compliant.
			const evaluation = await http("POST", `${BACKEND}/gcr/sessions/${session.sessionId}/evaluate`);
			for (const c of evaluation.cases.filter((c) => c.status === "FAIL")) {
				failed++;
				console.log(`EVAL FAIL  ${c.caseId.padEnd(4)} ${c.failed.join("; ")}`);
			}
			const counts = ["PASS", "FAIL", "NOT_RUN"].map((st) => `${evaluation.cases.filter((c) => c.status === st).length} ${st}`);
			console.log(`evaluation: ${evaluation.verdict} (${counts.join(", ")})`);
			if (!wanted.length && evaluation.verdict !== "COMPLIANT") failed++;
			// Guest sessions cannot get a report; a logged-in one gets its verify link.
			const report = await fetch(`${BACKEND}/gcr/sessions/${session.sessionId}/report`, { method: "POST" });
			const reportBody = await report.json().catch(() => ({}));
			console.log(`report: ${report.status} ${reportBody.verifyPath || reportBody.code || ""}`);
			if (![201, 403].includes(report.status) && !wanted.length) failed++;
		}
	} finally {
		for (const child of children) child.kill();
	}
	process.exit(failed ? 1 : 0);
}

main().catch((e) => {
	console.error(e.message);
	process.exit(1);
});
