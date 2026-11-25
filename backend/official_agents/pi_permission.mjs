// Pi's public blocking tool hook owns approval, as in T3's Pi adapter.
export default function minicodePermission(pi) {
  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.notify("minicode.permission.ready", "info");
  });
  pi.on("tool_call", async (event, ctx) => {
    const input = event.input && typeof event.input === "object" && !Array.isArray(event.input)
      ? event.input
      : event.input == null
        ? {}
        : { value: event.input };
    const approved = await ctx.ui.confirm("MiniCode tool approval", JSON.stringify({
      tool: event.toolName, input,
    }), { signal: ctx.signal });
    if (!approved) return { block: true, reason: "This tool call was declined in MiniCode." };
  });
}
