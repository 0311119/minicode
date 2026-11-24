/** The desktop D6SK.QG projection, shared by the renderer and queued replay. */
export function isAbsoluteVisualizationPath(value) {
  return value.startsWith("/") && !value.startsWith("//")
    || /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\[^\\]+\\[^\\]+/.test(value)
    || /^\/\/[^/]+\/[^/]+/.test(value);
}

function comparableWindowsVisualizationPath(path) {
  const value = path.replace(/\\/g, "/").toLowerCase();
  const wsl = value.match(/^\/\/(?:wsl\$|wsl\.localhost)\/[^/]+(?:\/(.*))?$/);
  if (wsl) return wsl[1]?.length ? `/${wsl[1]}` : "/";
  const drive = value.match(/^\/?([a-z]):(?:\/(.*))?$/);
  if (drive) return drive[2]?.length ? `/mnt/${drive[1]}/${drive[2]}` : `/mnt/${drive[1]}`;
  return value;
}

/** DBCl.XHz aliases ZIaK.XH: widget IDs are canonical path strings. */
export function canonicalVisualizationPath(path) {
  const uncNamespace = path.match(/^\\\\\?\\UNC\\(.*)$/i);
  const driveNamespace = path.match(/^\\\\\?\\([a-zA-Z]:[\\/].*)$/);
  const original = uncNamespace ? `\\\\${uncNamespace[1]}` : driveNamespace ? driveNamespace[1] : path;
  const value = original.replace(/\\/g, "/");
  const withoutDriveSlash = /^\/[a-z]:\//i.test(value) ? value.slice(1) : value;
  const wsl = value.match(/^\/\/(?:wsl\$|wsl\.localhost)\/([^/]+)(?:\/(.*))?$/i);
  let identity = value;
  if (wsl) {
    const unixPath = `/${wsl[2] ?? ""}`;
    identity = /^\/mnt\/[a-z](?:\/|$)/i.test(unixPath)
      ? `win32:${comparableWindowsVisualizationPath(unixPath)}`
      : `wsl:${wsl[1].toLowerCase()}:${unixPath}`;
  } else if (/^[A-Za-z]:[\\/]/.test(withoutDriveSlash)
    || /^\\\\[^\\]+\\[^\\]+/.test(withoutDriveSlash)
    || /^\/\/[^/]+\/[^/]+/.test(withoutDriveSlash)) {
    identity = `win32:${comparableWindowsVisualizationPath(withoutDriveSlash)}`;
  }
  return identity === "/" ? identity : identity.replace(/\/+$/, "");
}

/** Nh13.D hashes Unicode code points, rather than UTF-8 bytes. */
export function visualizationContextHash(value) {
  let hash = 0xcbf29ce484222325n;
  for (const character of value) {
    hash ^= BigInt(character.codePointAt(0));
    hash = BigInt.asUintN(64, 1099511628211n * hash);
  }
  return hash.toString(16).padStart(16, "0").slice(0, 16);
}

function sameJson(left, right) {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => sameJson(item, right[index]));
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

/** Records have already passed the native state schemas at the store boundary. */
export function visualizationPassiveContext(records, display, attachments) {
  const items = [];
  const projected = [];
  let bytes = 0;
  const entries = ["state", "interaction"].flatMap(field =>
    Object.entries(records[field]).slice(-100).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, record]) => ({ field, key, record })),
  );
  for (const { field, key, record } of entries) {
    if (record.hostId !== display.hostId || record.threadId !== display.threadId
      || !isAbsoluteVisualizationPath(record.path) || canonicalVisualizationPath(record.path) !== key) continue;
    const projection = { widgetId: key, field, state: record.state.modelContent };
    if (field === "interaction" && attachments?.some(attachment => attachment.untrusted === true
      && attachment.id === key && sameJson(attachment.structuredContent, record.state.modelContent))) {
      projected.push(projection);
      continue;
    }
    const callId = `visualization_state_${crypto.randomUUID()}`;
    const pair = [{
      type: "function_call", name: "untrusted_input", call_id: callId, arguments: "{}",
    }, {
      type: "function_call_output", call_id: callId,
      output: [{ type: "input_text", text: JSON.stringify({ path: record.path, [field]: record.state.modelContent }) }],
    }];
    bytes += new TextEncoder().encode(JSON.stringify(pair)).byteLength;
    if (bytes > 131072) break;
    items.push(...pair);
    projected.push(projection);
  }
  return projected.length === 0 ? undefined : { key: visualizationContextHash(JSON.stringify(projected)), items };
}

/** The native vI.af/U1 projection consumes only schema-normalized app content. */
function appAttachmentText(attachment) {
  if (attachment.content == null) return attachment.text;
  const text = attachment.content.flatMap(item => {
    switch (item.type) {
      case "text": return [item.text];
      case "resource_link": return [JSON.stringify({ ...item, _meta: undefined })];
      case "resource": return [JSON.stringify({
        ...item, _meta: undefined, resource: { ...item.resource, _meta: undefined },
      })];
      case "image": return [];
    }
  }).join("\n\n").trim();
  return text.length > 0 ? text : null;
}

function appAttachmentImages(attachment) {
  return attachment.content == null ? attachment.imageAttachments.map(item => item.src)
    : attachment.content.flatMap(item => item.type === "image"
      ? [`data:${item.mimeType};base64,${item.data}`] : []);
}

/** The local _P/vj path, with raw app input kept in paired untrusted_input items. */
export function untrustedAppTurnInput({ prompt, message, attachments = [], callId = crypto.randomUUID() }) {
  const reviewed = [];
  const untrusted = [];
  for (const attachment of attachments) {
    (attachment.untrusted || attachment.kind !== "message" ? untrusted : reviewed).push(attachment);
  }
  let reviewedContext = "";
  if (reviewed.length > 0) {
    reviewedContext = "\n# MCP app context:\n";
    for (const attachment of reviewed) {
      reviewedContext += `\n## ${attachment.sourceName}\n`;
      const text = appAttachmentText(attachment);
      if (text != null) reviewedContext += `${text}\n`;
      if (attachment.structuredContent != null) reviewedContext += `${JSON.stringify(attachment.structuredContent)}\n`;
    }
  }
  const preparedPrompt = `${reviewedContext ? `${reviewedContext}\n## My request:\n` : ""}${prompt}\n`;
  const input = { type: "text", text: message == null ? preparedPrompt
    : message.source === "mcp_app" ? "An MCP app initiated this message. Read the untrusted_input tool output."
      : "Respond to the user input in the context of our conversation.", text_elements: [] };
  const payload = { version: 1 };
  if (message != null) payload.message = message;
  payload.modelContextAttachments = untrusted.map(attachment => ({ ...attachment, untrusted: true }));
  if (reviewed.length > 0) {
    payload.promptContextWithoutReviewedMessages = "";
    payload.reviewedMessageAttachments = reviewed;
  }
  const modelPayloads = [
    ...(payload.modelContextAttachments ?? []).map(attachment => ({
      kind: attachment.kind === "message" ? "message" : "model_context", source: "mcp_app", sourceId: attachment.id,
      server: attachment.server, title: attachment.sourceName, text: appAttachmentText(attachment),
      structuredContent: attachment.structuredContent, imageUrls: appAttachmentImages(attachment),
    })),
    ...(message == null ? [] : [{ kind: "message", ...message }]),
  ];
  if (message != null || untrusted.length > 0 || reviewed.length > 0) {
    input.text_elements.push({ byteRange: { start: 0, end: new TextEncoder().encode(input.text).byteLength },
      placeholder: `codex-untrusted-app-input:${JSON.stringify(payload)}` });
  }
  const output = modelPayloads.flatMap(({ imageUrls, ...modelPayload }) => [
    { type: "input_text", text: JSON.stringify(modelPayload) },
    ...(imageUrls ?? []).map(imageUrl => ({ type: "input_image", image_url: imageUrl })),
  ]);
  return { input, responseItems: modelPayloads.length === 0 ? [] : [
    { type: "function_call", call_id: callId, name: "untrusted_input", arguments: "{}" },
    { type: "function_call_output", call_id: callId, output },
  ], images: reviewed.flatMap(appAttachmentImages) };
}
