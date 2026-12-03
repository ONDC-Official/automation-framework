/**
 * The test participant's page and API (plain HTTP, on the loopback interface only).
 *
 *   GET    /                      the page
 *   GET    /api/state             registration, flows, runs
 *   POST   /api/runs              {flowId, role: "INVESTOR_APP" | "DEPOSIT_ISSUER", auto}
 *   POST   /api/runs/:id/next     send the run's next step (when it is the participant's)
 *   POST   /api/runs/:id/auto     {auto}
 *   DELETE /api/runs/:id
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Registration } from "./sample-participant.ts";
import type { ParticipantRuns, ParticipantRunRole } from "./participant-runs.ts";

const PAGE = new URL("./participant-ui.html", import.meta.url);

export function startParticipantUi(o: { runs: ParticipantRuns; registration: Registration; port: number; flowSource: string }): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const body = async (): Promise<Record<string, unknown>> => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      try {
        return JSON.parse(Buffer.concat(chunks).toString() || "{}") as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      if (req.method === "GET" && path === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(readFileSync(PAGE, "utf8"));
      }
      if (req.method === "GET" && path === "/api/state") {
        return json(200, {
          participant: o.registration.origin,
          workbench: o.registration.workbench,
          flowSource: o.flowSource,
          cards: o.registration.cards.map((c) => ({ role: c.role, subscriber_id: c.subscriber_id, subscriber_url: c.subscriber_url })),
          flows: o.runs.flows.map((f) => ({ id: f.id, description: f.description, tags: f.tags ?? [], steps: f.sequence.length })),
          runs: o.runs.list().map((r) => o.runs.view(r.id)).reverse(),
        });
      }
      if (req.method === "POST" && path === "/api/runs") {
        const b = await body();
        const role = b["role"] === "DEPOSIT_ISSUER" ? "DEPOSIT_ISSUER" : "INVESTOR_APP";
        const run = o.runs.start(String(b["flowId"] ?? ""), role as ParticipantRunRole, b["auto"] !== false);
        return json(200, o.runs.view(run.id));
      }
      const m = /^\/api\/runs\/([\w-]+)(\/next|\/auto)?$/.exec(path);
      if (m) {
        const id = m[1]!;
        if (req.method === "POST" && m[2] === "/next") {
          await o.runs.sendNext(id);
          return json(200, o.runs.view(id));
        }
        if (req.method === "POST" && m[2] === "/auto") {
          o.runs.setAuto(id, (await body())["auto"] === true);
          return json(200, o.runs.view(id));
        }
        if (req.method === "GET" && !m[2]) return json(200, o.runs.view(id));
        if (req.method === "DELETE" && !m[2]) {
          o.runs.remove(id);
          return json(200, { removed: id });
        }
      }
      json(404, { error: `no ${req.method} ${path}` });
    } catch (e) {
      json(400, { error: (e as Error).message });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, "127.0.0.1", () => resolve({ server, url: `http://localhost:${(server.address() as { port: number }).port}` }));
  });
}
