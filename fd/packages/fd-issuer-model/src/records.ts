/** What the issuer model keeps for an application and a deposit, how it is built, and its error shape. */
import type { Identity, JsonObject } from "@ondc-fd/fd-transport";
import type { ErrorCodes } from "@ondc-fd/fd-errors";
import type { Templates } from "@ondc-fd/fd-templates";

export interface AppRecord {
  application: JsonObject;
  /** The investor app that signed application_create (P-8). */
  holder: string;
  quote: JsonObject;
  investor: { subscriberId: string; uri: string };
  transactionId: string;
  parties: Map<string, JsonObject>;
  nomination?: JsonObject;
  noNomineeDeclaration?: JsonObject;
  paymentInstruction?: JsonObject;
  /** Refunds raised against the application (payment_read returns them all). */
  refunds: JsonObject[];
  /** The state the application had when its quote expired (P-13). */
  stateBeforeExpiry?: string;
}

/** How a scripted transaction's issuer-initiated steps are sent (P-14). */
export interface Script {
  /** Hold kyc_initiate's callback this long, so on_kyc_status can overtake it (scenario 38). */
  holdKycCallbackMs?: number;
}

export interface DepositRecord {
  deposit: JsonObject;
  /** The investor app that holds it; absent for the pre-loaded worked deposit (P-8). */
  holder?: string;
  /** The holder's PANs, for portfolio_query and KYC standing (P-10). */
  pans: string[];
  /** Documents the issuer holds for this deposit. */
  documents: JsonObject[];
  /** Lifecycle events emitted on it. */
  events: JsonObject[];
  category: string;
  partialWithdrawals: number;
}

export interface IssuerOptions {
  templates: Templates;
  codes: ErrorCodes;
  identity: Identity;
  now?: () => Date;
  /** Delay before payment realisation and booking (P-4). */
  realisationDelayMs?: number;
  callbackDelayMs?: number;
  /** The VKYC window after funding for scripted transactions (P-14); default 30 seconds. */
  vkycWindowMs?: number;
}

export type Err = { code: string; message: string; fieldPath?: string; reference?: string };
