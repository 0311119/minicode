"use strict";

const crypto = require("node:crypto");

// These fields are supplied by the authenticated harness, never by page code
// or the model. The public command remains identical across approval.
const AUTHORITY_FIELDS = new Set(["conversation_id", "conversationId", "window_owner_id", "window_instance_id",
  "window_binding_token", "agent_control_id", "agent_turn_id", "operation_id", "operation_timeout_ms",
  "navigation_authorization", "browser_request_capture", "source_url", "controller_file_paths"]);

function publicBrowserCommand(payload) {
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !AUTHORITY_FIELDS.has(key)));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter(key => value[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function createBrowserCaptureSigner() {
  const key = crypto.randomBytes(32);
  const sign = body => crypto.createHmac("sha256", key).update(body).digest("base64url");
  return {
    issue(capture) {
      const body = canonicalJson(capture);
      return { body, signature: sign(body) };
    },
    verify(envelope, payload, remoteHostId) {
      if (!envelope || typeof envelope.body !== "string" || typeof envelope.signature !== "string") {
        throw new Error("Browser control requires the original captured request before approval.");
      }
      const actual = Buffer.from(envelope.signature);
      const expected = Buffer.from(sign(envelope.body));
      if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        throw new Error("The original Browser request capture is invalid.");
      }
      const capture = JSON.parse(envelope.body);
      const command = publicBrowserCommand(payload);
      if (capture.workspaceNavigation) command.url = payload.source_url;
      if (capture.conversationId !== payload.conversation_id || capture.windowInstanceId !== payload.window_instance_id
        || capture.windowBindingToken !== payload.window_binding_token || capture.remoteHostId !== remoteHostId
        || capture.agentControl.id !== payload.agent_control_id || capture.agentControl.turnId !== payload.agent_turn_id
        || canonicalJson(capture.command) !== canonicalJson(command)) {
        throw new Error("The Browser command or its original owner changed while approval was pending.");
      }
      return capture;
    },
  };
}

module.exports = { publicBrowserCommand, canonicalJson, createBrowserCaptureSigner };
