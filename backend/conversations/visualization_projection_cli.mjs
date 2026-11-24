import { readFileSync } from "node:fs";
import { untrustedAppTurnInput, visualizationPassiveContext } from "./visualization_projection.mjs";

const payload = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(payload.kind === "app_input" ? untrustedAppTurnInput(payload)
  : visualizationPassiveContext(payload.records, payload.display, payload.attachments) ?? null));
