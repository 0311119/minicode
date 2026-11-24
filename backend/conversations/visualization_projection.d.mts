export type VisualizationJson = string | number | boolean | null | VisualizationJson[]
  | { [key: string]: VisualizationJson };
export interface VisualizationStateRecord {
  hostId: string;
  threadId: string;
  path: string;
  state: { modelContent: VisualizationJson };
}
export interface VisualizationStateRecords {
  state: Record<string, VisualizationStateRecord>;
  interaction: Record<string, VisualizationStateRecord>;
}
export interface VisualizationUntrustedAttachment {
  id: string;
  untrusted: boolean;
  structuredContent?: VisualizationJson;
}
export type VisualizationPassiveItem = {
  type: "function_call";
  name: "untrusted_input";
  call_id: string;
  arguments: "{}";
} | {
  type: "function_call_output";
  call_id: string;
  output: [{ type: "input_text"; text: string }];
};
export interface VisualizationPassiveContext {
  key: string;
  items: VisualizationPassiveItem[];
}
export function isAbsoluteVisualizationPath(value: string): boolean;
export function canonicalVisualizationPath(path: string): string;
export function visualizationContextHash(value: string): string;
export function visualizationPassiveContext(records: VisualizationStateRecords,
  display: { hostId: string; threadId: string }, attachments?: readonly VisualizationUntrustedAttachment[],
): VisualizationPassiveContext | undefined;

export interface UntrustedAppMessage {
  source: "mcp_app" | "visualization";
  sourceId: string;
  text: string;
  imageUrls?: string[];
  structuredContent?: Record<string, VisualizationJson>;
}
export type AppModelContextAttachment = {
  kind: "context" | "message";
  id: string;
  untrusted: boolean;
  sourceName: string;
  server?: string;
  structuredContent?: Record<string, VisualizationJson>;
} & ({ text: string | null; imageAttachments: { src: string }[] }
  | { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
    | { type: "resource_link"; uri: string; name: string }
    | { type: "resource"; resource: Record<string, VisualizationJson> })[] });
export interface UntrustedAppTurnInput {
  input: { type: "text"; text: string; text_elements: { byteRange: { start: number; end: number }; placeholder: string }[] };
  responseItems: ({ type: "function_call"; call_id: string; name: "untrusted_input"; arguments: "{}" }
    | { type: "function_call_output"; call_id: string;
      output: ({ type: "input_text"; text: string } | { type: "input_image"; image_url: string })[] })[];
  images: string[];
}
export function untrustedAppTurnInput(context: {
  prompt: string; message?: UntrustedAppMessage | null; attachments?: AppModelContextAttachment[]; callId?: string;
}): UntrustedAppTurnInput;
