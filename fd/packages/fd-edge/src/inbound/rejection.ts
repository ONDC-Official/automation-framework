import type { ErrorCode } from "@ondc-fd/fd-errors";

/** A message refused with a catalogued code: it ends the inbound pipeline as an HTTP 200 NACK. */
export class Rejection extends Error {
  readonly code: ErrorCode;
  readonly fieldPath: string | undefined;
  constructor(code: ErrorCode, message: string, fieldPath?: string) {
    super(message);
    this.code = code;
    this.fieldPath = fieldPath;
  }
}
