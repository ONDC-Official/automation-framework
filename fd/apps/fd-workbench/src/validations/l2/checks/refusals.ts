/**
 * Refusals: a request the flow sends to be refused (`expectError` on the request or its callback,
 * or implied by `staleVersion` → FD-PROTOCOL-0011, `wrongDigest` → FD-PRODUCT-0011) must be refused
 * with exactly that code, and a correct request must not be refused. FD-PROTOCOL-0011 carries the
 * current version in `reference`; FD-PROTOCOL-0012 names the contradicted field in `fieldPath`.
 *
 * For an investor app under test, its request is right when the workbench issuer refused it with
 * the expected code (the step is a SUCCESS), and wrong when it was accepted.
 *
 * Rules from automation-fd-contract (`investor.ts`), written here for the FD workbench.
 */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { callbackOf, requestOf } from "../../../fd-mock-service/index.ts";
import type { FlowStep } from "../../../fd-mock-service/index.ts";
import { isObj, obj, parse } from "../../../utils/json.ts";
import type { Check } from "./check-context.ts";
import { expectedRefusal } from "./check-context.ts";

export const refusals: Check = ({ flow, e, kind, step, body }) => {
  const findings: string[] = [];

  /** A refusal of the request `request`: the expected code, and what that code must carry. */
  const refused = (request: FlowStep, callback: FlowStep | undefined, error: JsonObject, application: unknown, where: string) => {
    const code = error["code"];
    const expected = expectedRefusal(request, callback);
    if (expected && code !== expected) findings.push(`${request.key}: the flow sends this to be refused with ${expected}; the issuer refused it with ${String(code)} (${where}/code)`);
    if (!expected) findings.push(`${request.key}: the issuer refused a correct ${request.type} with ${String(code)}: ${String(error["message"] ?? "")} (${where}/code)`);
    const version = obj(application)["version"];
    if (code === "FD-PROTOCOL-0011" && Number.isInteger(version) && error["reference"] !== String(version)) findings.push(`${request.key}: FD-PROTOCOL-0011 must carry the current version ${String(version)} in reference, not ${JSON.stringify(error["reference"])} (${where}/reference)`);
    if (code === "FD-PROTOCOL-0012" && !(typeof error["fieldPath"] === "string" && error["fieldPath"].startsWith("/"))) findings.push(`${request.key}: FD-PROTOCOL-0012 must name the contradicted field in fieldPath, not ${JSON.stringify(error["fieldPath"])} (${where}/fieldPath)`);
  };
  /** The request `request` was answered without a refusal. */
  const accepted = (request: FlowStep, callback: FlowStep | undefined) => {
    const expected = expectedRefusal(request, callback);
    if (expected) findings.push(`${request.key}: the flow sends this to be refused with ${expected}; the issuer accepted it`);
  };

  switch (kind) {
    case "request": {
      // The investor app's request, answered by the workbench issuer.
      const expected = expectedRefusal(step, callbackOf(flow, step));
      if (!expected) return { findings };
      const answer = parse(e.responseBody);
      const code = obj(answer["error"])["code"] ?? obj(obj(answer["message"])["error"])["code"];
      if (code === expected) return { findings, success: true, applied: true };
      // An accepted async request is refused on its callback, which is the workbench's own: nothing to judge here.
      if (code === undefined && isObj(obj(answer["message"])["ack"]) && step.pair) return { findings };
      findings.push(`${step.key}: the flow expects this request to be refused with ${expected}; it was ${code === undefined ? "accepted" : `refused with ${String(code)}`}`);
      return { findings, applied: true };
    }
    case "ack": {
      if (obj(obj(body["message"])["ack"])["status"] !== "NACK") return { findings };
      refused(step, callbackOf(flow, step), obj(body["error"]), undefined, "/error");
      return { findings, success: true, applied: true };
    }
    case "answer": {
      const m = obj(body["message"]);
      const error = isObj(body["error"]) ? body["error"] : isObj(m["error"]) ? m["error"] : undefined;
      if (error) refused(step, undefined, error, m["application"], isObj(body["error"]) ? "/error" : "/message/error");
      else accepted(step, undefined);
      return { findings, applied: error !== undefined || expectedRefusal(step) !== undefined };
    }
    case "callback": {
      const m = obj(body["message"]);
      const request = requestOf(flow, step);
      if (request) {
        if (isObj(m["error"])) refused(request, step, m["error"], m["application"], "/message/error");
        else accepted(request, step);
      }
      return { findings, applied: request !== undefined && (isObj(m["error"]) || expectedRefusal(request, step) !== undefined) };
    }
  }
};
