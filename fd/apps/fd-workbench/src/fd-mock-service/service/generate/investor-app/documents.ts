/** DOCUMENTS: the booked deposit's documents, read from the issuer. */
import type { JsonObject } from "@ondc-fd/fd-transport";
import { obj, parse } from "../../../../utils/json.ts";
import type { Builder } from "../build-context.ts";

export const documents: Record<string, Builder> = {
  async document_list({ c, k, needDeposit }) {
    const e = await k.send("document_list", {}, { params: { depositId: needDeposit() } });
    c.documentIds = ((obj(parse(e.responseBody)["message"])["documents"] as JsonObject[] | undefined) ?? []).map((x) => String(obj(x)["documentId"]));
    return e;
  },
  document_read({ c, k, step }) {
    const documentId = c.documentIds[0];
    if (!documentId) throw new Error(`${step.key}: no document listed yet (document_list first)`);
    return k.send("document_read", {}, { params: { documentId } });
  },
};
