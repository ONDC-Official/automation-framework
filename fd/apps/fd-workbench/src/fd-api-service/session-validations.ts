/**
 * The website session's validation settings (`sessionDifficulty`, set on the website's session
 * page), honoured for FD as the Beckn workbench honours them (automation-api-service
 * `validation-controller.ts`, `validate-context.ts`, `async-validations.ts`; the ONIX workbench
 * plugin's defaults):
 *
 *   headerValidaton       off: the message's signature is not checked
 *   protocolValidations   on: FD's L1 rules (the build's x-validations, JVAL) run on each incoming
 *                         message; the first broken rule is a NACK (SCHEMA_VIOLATION, its field)
 *   timeValidations       on: a request whose context.timestamp is before the latest in its
 *                         transaction is a NACK (MESSAGE_EXPIRED). FD: requests only. The spec lets
 *                         the issuer's callbacks and webhooks arrive out of order (scenario 38: the
 *                         highest version wins), so they are not held to it.
 *   stopAfterFirstNack    on: once a step of the flow has failed, every later message is a NACK
 *                         (FLOW_STOPPED_AFTER_NACK). FD: a refusal the flow expects is not a
 *                         failure (the step is SUCCESS, as the website shows it).
 *
 * They apply to a website session's messages only; other traffic (scenarios, the console, tests)
 * gets fd-edge's own checks, as before.
 */
import type { InboundPolicy, JsonObject } from "@ondc-fd/fd-transport";
import type { Recorder } from "./recorder.ts";
import type { JvalTest } from "../validations/index.ts";
import { runTests } from "../validations/index.ts";
import type { ApiData } from "../fd-mock-service/index.ts";
import { checkAnswer } from "../fd-mock-service/index.ts";
import { describeRule } from "./validate-payload.ts";

export interface SessionSettings {
  headerValidaton: boolean;
  protocolValidations: boolean;
  timeValidations: boolean;
  stopAfterFirstNack: boolean;
}

/** The Beckn workbench's defaults for a session with no settings (workbench-main receiver.defaultDifficulty). */
export const DEFAULT_SETTINGS: SessionSettings = { headerValidaton: true, protocolValidations: true, timeValidations: true, stopAfterFirstNack: false };

/** The session's settings, its own over the defaults. */
export function settingsOf(sessionDifficulty: unknown): SessionSettings {
  const d = (sessionDifficulty ?? {}) as Partial<Record<keyof SessionSettings, unknown>>;
  const pick = (k: keyof SessionSettings) => (typeof d[k] === "boolean" ? (d[k] as boolean) : DEFAULT_SETTINGS[k]);
  return { headerValidaton: pick("headerValidaton"), protocolValidations: pick("protocolValidations"), timeValidations: pick("timeValidations"), stopAfterFirstNack: pick("stopAfterFirstNack") };
}

/** A step that failed, as the website shows it: the flow's own check said ERROR, or (unjudged) the answer was a NACK or an error. */
export const failedStep = (a: ApiData) => (a.judged?.subStatus ?? checkAnswer(a.response)) === "ERROR";

/** fd-edge's inbound policy for the FD workbench: the session settings of the message's website session. */
export function sessionPolicy(recorder: () => Recorder | undefined, rules: (action: string) => Promise<JvalTest[]>): InboundPolicy {
  return {
    async checkSignature({ receiver, claimed, context }) {
      const found = await recorder()?.messageSession(receiver.role, context, claimed);
      return found ? found.settings.headerValidaton : true;
    },
    async check({ receiver, route, body, context, signerId }) {
      const found = await recorder()?.messageSession(receiver.role, context, signerId);
      if (!found) return undefined;
      const { settings, transaction } = found;
      // In the Beckn order: the protocol rules, then the context against the flow's history.
      if (settings.protocolValidations) {
        const broken = runTests(await rules(route.action), body as JsonObject)[0];
        if (broken) return { transport: "SCHEMA_VIOLATION", message: `${broken.name}: ${broken.pointer} ${describeRule(broken.rule)}`, fieldPath: broken.pointer };
      }
      if (settings.timeValidations && route.kind === "operation" && transaction?.latestTimestamp) {
        const at = Date.parse(String(context["timestamp"]));
        if (Number.isFinite(at) && at < Date.parse(transaction.latestTimestamp)) {
          return { transport: "MESSAGE_EXPIRED", message: `stale context timestamp: ${String(context["timestamp"])} is before latest timestamp in transaction history: ${transaction.latestTimestamp}`, fieldPath: "/context/timestamp" };
        }
      }
      if (settings.stopAfterFirstNack && transaction?.apiList.some(failedStep)) {
        return { transport: "FLOW_STOPPED_AFTER_NACK", message: "flow history already has a failed response" };
      }
      return undefined;
    },
  };
}
