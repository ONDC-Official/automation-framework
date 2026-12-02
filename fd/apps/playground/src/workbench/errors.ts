/** The workbench routes' refusals, answered as the mock service answers them. */

/** An HTTP error with its status (a missing session or transaction is 500, as the mock answers). */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
/** A mock-service refusal: HTTP 200 with a NACK and error 31001, as the mock answers. */
export class NackError extends Error {}
