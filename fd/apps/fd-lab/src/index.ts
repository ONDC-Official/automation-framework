/**
 * fd-lab's public surface (`@ondc-fd/lab`): the developer tools as a workbench extension, for the
 * apps that start a workbench with them (the test participant uses the sweep). Only re-exports;
 * the command line is cli.ts.
 */
export { labExtension } from "./lab.ts";
export { runDemo } from "./commands/demo.ts";
