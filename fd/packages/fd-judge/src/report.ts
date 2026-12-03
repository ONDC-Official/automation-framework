/**
 * The report: one self-contained HTML page (no external resources) with the verdict, each check
 * and the exchanges it rests on, the scenarios, coverage, and every exchange with its bodies
 * masked. Also the JSON it is built from.
 */
import type { Exchange } from "@ondc-fd/fd-transport";
import type { Check, ScenarioOutcome, Verdict } from "./judge.ts";
import { maskExchange } from "./mask.ts";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const pretty = (text: string) => {
  if (!text) return "";
  try {
    const s = JSON.stringify(JSON.parse(text), null, 2);
    return s.length > 60_000 ? `${s.slice(0, 60_000)}\n… (${s.length - 60_000} more characters)` : s;
  } catch {
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  }
};

export interface ReportInput {
  verdict: Verdict;
  exchanges: Exchange[];
  scenarios?: ScenarioOutcome[];
  title?: string;
  specVersion?: string;
}

/** The JSON report: the verdict, and the participant's exchanges with personal data masked. */
export function reportJson(input: ReportInput) {
  return { verdict: input.verdict, scenarios: input.scenarios ?? [], exchanges: input.exchanges.filter((e) => e.counterparty === input.verdict.participant).map(maskExchange) };
}

const OUTCOME_LABEL: Record<Check["outcome"], string> = { pass: "Pass", fail: "Fail", info: "Info", "not-run": "Not run" };

export function reportHtml(input: ReportInput): string {
  const v = input.verdict;
  const ex = input.exchanges.filter((e) => e.counterparty === v.participant).map(maskExchange);
  const check = (c: Check) => `
    <section class="check ${c.outcome}">
      <header><span class="pill ${c.outcome}">${OUTCOME_LABEL[c.outcome]}</span><h3>${esc(c.title)}</h3><span class="sum">${esc(c.summary)}</span></header>
      ${c.items.length ? `<ul>${c.items.slice(0, 200).map((i) => `<li>${i.seq ? `<a href="#x${i.seq}">#${i.seq}</a> ` : ""}${i.action ? `<code>${esc(i.action)}</code> ` : ""}${esc(i.message)}</li>`).join("")}${c.items.length > 200 ? `<li>… ${c.items.length - 200} more</li>` : ""}</ul>` : ""}
    </section>`;
  const scen = (input.scenarios ?? []).filter((s) => s.outcome !== "skipped");
  const rows = ex
    .map((e) => {
      const bad = e.findings.some((f) => f.severity === "error");
      return `<details id="x${e.seq}" class="${bad ? "bad" : ""}"><summary><span class="n">#${e.seq}</span><span class="t">${esc(e.at.slice(11, 23))}</span><span class="dir">${e.direction === "in" ? "← from them" : "→ to them"}</span><code>${esc(e.action ?? e.method)}</code><span class="st">${e.status ?? "—"}</span><span class="ms">${e.durationMs} ms</span>${e.fault ? `<span class="fault">fault: ${esc(e.fault)}</span>` : ""}${bad ? `<span class="flag">${e.findings.filter((f) => f.severity === "error").length} error</span>` : ""}</summary>
        <div class="xb"><p class="url">${esc(e.method)} ${esc(e.url)}</p>${e.findings.length ? `<ul class="f">${e.findings.map((f) => `<li class="${f.severity}">${esc(f.severity)} · ${esc(f.code)} · ${esc(f.message)}${f.fieldPath ? ` · <code>${esc(f.fieldPath)}</code>` : ""}</li>`).join("")}</ul>` : ""}
        ${e.requestBody ? `<h4>Request</h4><pre>${esc(pretty(e.requestBody))}</pre>` : ""}${e.responseBody ? `<h4>Answer</h4><pre>${esc(pretty(e.responseBody))}</pre>` : ""}</div></details>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(input.title ?? `FD conformance report: ${v.participant}`)}</title>
<style>
:root{--bg:#f5f7f8;--surface:#fff;--ink:#16222c;--muted:#5b6973;--line:#d8dfe3;--pass:#1f7a4a;--pass-soft:#def2e6;--fail:#b3261e;--fail-soft:#fbe4e2;--info:#0e6b6b;--info-soft:#dcefee;--code:#eef2f4;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#0f161c;--surface:#16212a;--ink:#e3eaee;--muted:#93a2ac;--line:#263540;--pass:#5fcf8f;--pass-soft:#15352a;--fail:#ff8a80;--fail-soft:#3d1a18;--info:#5cc4c0;--info-soft:#163a3c;--code:#1c2932;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;padding:28px max(16px,env(safe-area-inset-left))}
main{max-width:980px;margin:0 auto;display:grid;gap:22px}h1,h2,h3{margin:0;line-height:1.25}h1{font-size:26px}h2{font-size:18px}h3{font-size:15px}
code,pre{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:12.5px}code{background:var(--code);padding:1px 5px;border-radius:4px}
.meta{color:var(--muted);display:flex;flex-wrap:wrap;gap:6px 16px}.verdict{display:inline-block;font-weight:700;font-size:18px;padding:6px 16px;border-radius:8px}
.verdict.PASS{background:var(--pass-soft);color:var(--pass)}.verdict.FAIL{background:var(--fail-soft);color:var(--fail)}.verdict.INCOMPLETE{background:var(--info-soft);color:var(--info)}.verdict.NO{background:var(--code);color:var(--muted)}
.counts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.counts div{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:10px 14px}.counts b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
.check{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:12px 16px}.check.fail{border-color:var(--fail)}.check header{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:baseline}.check .sum{color:var(--muted)}
.check ul{margin:8px 0 0;padding-left:18px;display:grid;gap:3px}.pill{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:2px 8px;border-radius:99px}
.pill.pass{background:var(--pass-soft);color:var(--pass)}.pill.fail{background:var(--fail-soft);color:var(--fail)}.pill.info{background:var(--info-soft);color:var(--info)}.pill.not-run{background:var(--code);color:var(--muted)}
table{width:100%;border-collapse:collapse;background:var(--surface);border:1px solid var(--line);border-radius:8px;overflow:hidden}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);background:var(--code)}
.ok{color:var(--pass);font-weight:600}.no{color:var(--fail);font-weight:600}.scroll{overflow-x:auto}
details{background:var(--surface);border:1px solid var(--line);border-radius:6px;margin-bottom:6px}details.bad{border-color:var(--fail)}summary{cursor:pointer;display:flex;flex-wrap:wrap;gap:6px 12px;padding:7px 10px;align-items:center}
summary .n{font-weight:600;min-width:42px}summary .t,summary .ms,summary .dir{color:var(--muted);font-variant-numeric:tabular-nums}.fault{color:var(--info)}.flag{color:var(--fail);font-weight:600}
.xb{padding:0 12px 12px}.xb pre{background:var(--code);padding:10px;border-radius:6px;overflow-x:auto;white-space:pre;max-height:420px}.url{color:var(--muted);word-break:break-all}.f{padding-left:18px}.f .error{color:var(--fail)}
.cov{display:flex;flex-wrap:wrap;gap:6px}.cov code.done{background:var(--pass-soft);color:var(--pass)}footer{color:var(--muted);font-size:12.5px;border-top:1px solid var(--line);padding-top:12px}
</style></head><body><main>
<header style="display:grid;gap:10px">
  <h1>FD conformance report</h1>
  <div class="meta"><span>Participant <code>${esc(v.participant)}</code> as ${v.role === "DEPOSIT_ISSUER" ? "deposit issuer" : "investor app"}</span>${input.specVersion ? `<span>Spec ${esc(input.specVersion)}</span>` : ""}<span>Judged ${esc(v.judgedAt)}</span>${v.window.from ? `<span>Evidence ${esc(v.window.from)} → ${esc(v.window.to)}</span>` : ""}</div>
  <div><span class="verdict ${v.verdict === "NO EVIDENCE" ? "NO" : v.verdict}">${esc(v.verdict)}</span></div>
</header>
<section class="counts"><div><b>${v.counts.exchanges}</b>exchanges</div><div><b>${v.counts.toParticipant}</b>sent to them</div><div><b>${v.counts.fromParticipant}</b>received from them</div><div><b>${v.coverage.exercised.length} / ${v.coverage.required.length}</b>role's actions exercised</div></section>
<section style="display:grid;gap:10px"><h2>Checks</h2>${v.checks.filter((c) => c.id !== "coverage").map(check).join("")}</section>
${scen.length ? `<section style="display:grid;gap:10px"><h2>Scenarios</h2><div class="scroll"><table><thead><tr><th>#</th><th>Scenario</th><th>Coverage</th><th>Result</th></tr></thead><tbody>${scen.map((s) => `<tr><td>${s.number}</td><td>${esc(s.text.replace(/\*\*/g, ""))}${s.outcome === "fail" ? `<br><span class="no">${esc(s.steps?.find((x) => !x.ok)?.name ?? "")}: ${esc(s.steps?.find((x) => !x.ok)?.detail ?? "")}</span>` : ""}</td><td>${esc(s.coverage)}</td><td class="${s.outcome === "pass" ? "ok" : "no"}">${s.outcome}</td></tr>`).join("")}</tbody></table></div></section>` : ""}
<section style="display:grid;gap:10px"><h2>Coverage</h2><p class="meta">Green: exercised in this run. Coverage is reported, not judged: one run rarely touches every action.</p><div class="cov">${v.coverage.required.map((a) => `<code class="${v.coverage.exercised.includes(a) ? "done" : ""}">${esc(a)}</code>`).join("")}</div></section>
<section><h2 style="margin-bottom:10px">Exchanges</h2><p class="meta" style="margin:0 0 10px">Personal data in these bodies is masked (identifiers, contact details, dates of birth, addresses, account numbers, names).</p>${rows || "<p>No exchanges.</p>"}</section>
<footer>Generated by the FD workbench judge. The verdict covers only the exchanges listed; it is not a certificate.</footer>
</main></body></html>`;
}
