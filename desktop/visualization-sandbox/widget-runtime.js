"use strict";

(() => {
  const resourceDomains = ["blob:", "data:", "https://persistent.oaistatic.com/plugins/visualize/",
    "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://esm.sh", "https://fonts.bunny.net",
    "https://fonts.googleapis.com", "https://fonts.gstatic.com", "https://unpkg.com"];
  const documentCsp = ["default-src 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'",
    "frame-src 'none'", `script-src 'unsafe-inline' 'unsafe-eval' ${resourceDomains.join(" ")}`,
    `style-src 'unsafe-inline' ${resourceDomains.join(" ")}`, `img-src ${resourceDomains.join(" ")}`,
    `font-src ${resourceDomains.join(" ")}`, `media-src ${resourceDomains.join(" ")}`,
    "connect-src blob: data:", "worker-src blob:"].join("; ");

  class EventIterator {
    pending = [];
    events = [];
    ended = false;
    push(value) {
      if (this.ended) return;
      const next = this.pending.shift();
      if (next) next.resolve({ done: false, value }); else this.events.push(value);
    }
    next() {
      if (this.events.length > 0) return Promise.resolve({ done: false, value: this.events.shift() });
      if (this.ended) return Promise.resolve({ done: true, value: undefined });
      return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
    }
    finish() {
      this.ended = true;
      for (const next of this.pending.splice(0)) next.resolve({ done: true, value: undefined });
    }
    return() {
      this.events.length = 0;
      this.finish();
      return Promise.resolve({ done: true, value: undefined });
    }
    throw(error) {
      this.ended = true;
      this.events.length = 0;
      for (const next of this.pending.splice(0)) next.reject(error);
      return Promise.reject(error);
    }
  }

  /** This SDK executes inside the authored document. Electron stays in preload. */
  function installWidgetSdk({ runId, widgetId, initialGlobals }) {
    const { port1: port, port2: remote } = new MessageChannel();
    const calls = new Map();
    let disposed = false;
    const globals = { ...initialGlobals };
    const apply = update => {
      Object.assign(globals, update);
      globalThis.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: update } }));
    };
    const call = (name, ...args) => new Promise((resolve, reject) => {
      if (disposed) {
        reject(Object.assign(Error("MCP sandbox RPC aborted."), { name: "AbortError" }));
        return;
      }
      const { port1: response, port2: transferred } = new MessageChannel();
      let finished = false;
      let timer;
      const finish = (callback, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        calls.delete(response);
        response.onmessage = null;
        response.close();
        callback(value);
      };
      calls.set(response, () => {
        response.postMessage(["ABORT"]);
        finish(reject, Object.assign(Error("MCP sandbox RPC aborted."), { name: "AbortError" }));
      });
      timer = setTimeout(() => finish(reject,
        Object.assign(Error("MCP sandbox RPC timed out."), { name: "TimeoutError" })), 30_000);
      response.onmessage = event => {
        const [type, value] = event.data;
        if (type === "RESOLVE") finish(resolve, value);
        else finish(reject, Object.assign(Error(value?.message || "MCP sandbox host call failed."), value));
      };
      try { port.postMessage(["CALL", name, ...args], [transferred]); }
      catch (error) { transferred.close(); finish(reject, error); }
    });
    port.onmessage = event => { if (event.data[0] === "GLOBALS") apply(event.data[1]); };
    port.start();
    const api = {
      callTool: (name, args) => call("callTool", name, args),
      sendFollowUpMessage: payload => call("sendFollowUpMessage", payload),
      openExternal: payload => call("openExternal", payload),
      requestDisplayMode: async payload => {
        const result = await call("requestDisplayMode", payload);
        apply({ displayMode: result.mode });
        return result;
      },
      setWidgetState: async state => {
        apply({ widgetState: state });
        const result = await call("updateWidgetState", widgetId, state);
        // Ordinary p99M.tD acknowledges a persisted update with void.
        if (result !== undefined) throw Object.assign(Error("The host could not persist the model context update"), {
          code: -32000, data: { code: result?.code ?? "update_model_context_persistence_failed",
            retryable: result?.retryable ?? true },
        });
      },
    };
    globalThis.openai = new Proxy(api, {
      get(target, property) { return property in target ? target[property] : globals[property]; },
      set(_target, property, value) { globals[property] = value; return true; },
      ownKeys(target) { return [...new Set([...Reflect.ownKeys(target), ...Reflect.ownKeys(globals)])]; },
      getOwnPropertyDescriptor() { return { configurable: true, enumerable: true }; },
    });
    const dispose = () => {
      disposed = true;
      globalThis.removeEventListener("pagehide", dispose);
      for (const abort of calls.values()) abort();
      port.onmessage = null;
      port.close();
    };
    globalThis.addEventListener("pagehide", dispose, { once: true });
    try {
      globalThis.parent.postMessage({ type: "minicode-visualization-runtime-connect", runId, port: remote }, "*", [remote]);
    } catch (error) { remote.close(); dispose(); throw error; }
    let fatalError = false;
    globalThis.addEventListener("error", event => {
      if (event.target === globalThis) {
        fatalError = true;
        port.postMessage(["EVENT", { type: "error", errorSource: "runtime",
          error: { name: event.error?.name, message: event.message || "Inline visualization failed" } }]);
      }
    });
    const rendered = () => {
      // Execution reaches this callback after the authored DOM and scripts have
      // loaded. Host init and webview load do not emit this generator status.
      port.postMessage(["EVENT", { type: "environment_status", status: 2 }]);
      port.postMessage(["EVENT", { type: "run_complete", wasFatalError: fatalError }]);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", rendered, { once: true });
    else queueMicrotask(rendered);
  }

  function create(target, hostCall) {
    let current = null;
    let globals = {};
    const disposeDocument = () => {
      if (current === null) return;
      const document = current;
      current = null;
      target.removeEventListener("message", document.receive);
      for (const [response, request] of document.requests) {
        request.abort();
        response.onmessage = null;
        response.postMessage(["REJECT", { message: "MCP sandbox RPC aborted.", name: "AbortError" }]);
        response.close();
      }
      document.requests.clear();
      document.channel?.close(); document.frame.remove(); document.iterator.return();
    };
    const setGlobals = update => {
      Object.assign(globals, update);
      current?.channel?.postMessage(["GLOBALS", update]);
    };
    const setTheme = theme => {
      target.document.documentElement.style.colorScheme = theme;
      setGlobals({ theme });
    };
    const run = payload => {
      disposeDocument();
      const runId = target.crypto.randomUUID();
      const frame = target.document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.setAttribute("allow", "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-write 'none'");
      frame.title = "Interactive visualization";
      const iterator = new EventIterator();
      const runState = { frame, iterator, channel: null, receive: null, requests: new Map() };
      const initialGlobals = { ...globals, displayMode: payload.displayMode, maxWidth: payload.maxWidth,
        maxHeight: payload.maxHeight, theme: payload.theme, widgetState: payload.widgetState,
        toolInput: payload.toolInput, toolOutput: payload.toolOutput,
        toolResponseMetadata: payload.toolResponseMetadata, userAgent: payload.userAgent };
      runState.receive = event => {
        const message = event.data;
        if (current !== runState || event.source !== frame.contentWindow
          || message?.type !== "minicode-visualization-runtime-connect" || message.runId !== runId
          || runState.channel !== null) return;
        runState.channel = message.port;
        message.port.onmessage = async request => {
          const [type, name, ...args] = request.data;
          if (type === "EVENT") {
            iterator.push(name);
            if (name.type === "run_complete") iterator.finish();
            return;
          }
          const [response] = request.ports;
          if (type !== "CALL" || response === undefined) return;
          const abort = new AbortController();
          runState.requests.set(response, abort);
          response.onmessage = message => {
            if (Array.isArray(message.data) && message.data[0] === "ABORT") abort.abort();
          };
          response.start();
          try {
            const result = await hostCall(name, args, abort.signal);
            if (runState.requests.has(response)) response.postMessage(["RESOLVE", result]);
          }
          catch (error) {
            if (runState.requests.has(response)) response.postMessage(["REJECT", error instanceof Error
              ? { message: error.message, name: error.name,
                ...(typeof error.code === "number" ? { code: error.code } : {}),
                ...(error.data === undefined ? {} : { data: error.data }) } : error]);
          }
          finally {
            if (runState.requests.delete(response)) { response.onmessage = null; response.close(); }
          }
        };
        message.port.start();
      };
      current = runState;
      target.addEventListener("message", runState.receive);
      const document = new target.DOMParser().parseFromString(payload.html, "text/html");
      const meta = document.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy"; meta.content = documentCsp;
      const script = document.createElement("script");
      script.textContent = `(${installWidgetSdk.toString()})(${JSON.stringify({ runId, widgetId: payload.widgetId,
        initialGlobals }).replaceAll("<", "\\u003c")});`;
      document.head.prepend(meta, script);
      frame.srcdoc = "<!doctype html>" + document.documentElement.outerHTML;
      target.document.body.append(frame);
      return iterator;
    };
    return { run, setGlobals, setTheme, dispose: disposeDocument };
  }

  const api = { create, EventIterator, documentCsp, installWidgetSdk };
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.MiniCodeVisualizationRuntime = api;
})();
