/** The mock service's errors, as the Beckn mock answers them (flow-routes.ts turns them into responses). */

/** A failure with its HTTP status (a missing session or transaction is 500, as the mock answers). */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A mock-service refusal: HTTP 200 with a NACK and error 31001, as the mock answers. */
export class NackError extends Error {}
