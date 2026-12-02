/** The bank's modules, each one concern; they reach each other through this, set once at construction. */
import type { Applications } from "./applications.ts";
import type { Deposits } from "./deposits.ts";
import type { Holdings } from "./holdings.ts";
import type { IndexDesk } from "./index-desk.ts";
import type { Pricing } from "./pricing.ts";
import type { Push } from "./push.ts";

export interface BankModules {
  pricing: Pricing;
  applications: Applications;
  push: Push;
  deposits: Deposits;
  holdings: Holdings;
  index: IndexDesk;
}
