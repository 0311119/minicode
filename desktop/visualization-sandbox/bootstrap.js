"use strict";

(() => {
  const REQUIRED = ["navigate", "notifyMcpAppsHostContext", "notifyMcpAppsToolCancelled",
    "notifyMcpAppsToolInput", "notifyMcpAppsToolResult", "requestMcpAppsResourceTeardown",
    "runWidgetCode", "setAdditionalGlobals", "setSafeArea", "setTheme", "setWidgetData", "setWidgetView"];

  function rpcAborted() {
    return Object.assign(Error("MCP sandbox RPC aborted."), { name: "AbortError" });
  }

  function serializeError(error) {
    return error instanceof Error ? { message: error.message || "MCP sandbox host call failed.",
      name: error.name, ...(typeof error.code === "number" ? { code: error.code } : {}),
      ...(error.data === undefined ? {} : { data: error.data }) } : error;
  }

  function remoteCall(port, args, { signal } = {}) {
    port.start();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(rpcAborted()); return; }
      const { port1: response, port2: transferred } = new MessageChannel();
      let finished = false;
      let timer;
      const finish = (callback, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        response.onmessage = null;
        response.close();
        callback(value);
      };
      const abort = () => {
        response.postMessage(["ABORT"]);
        finish(reject, rpcAborted());
      };
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => finish(reject,
        Object.assign(Error("MCP sandbox RPC timed out."), { name: "TimeoutError" })), 30_000);
      response.onmessage = event => {
        const [type, value] = event.data;
        finish(type === "RESOLVE" ? resolve : reject, value);
      };
      try { port.postMessage(["CALL", ...args], [transferred]); }
      catch (error) { transferred.close(); finish(reject, error); }
    });
  }

  function serveRequest(receiver, handler, owned, lifetime, onSettled) {
    const pending = new Map();
    owned.add(receiver);
    const close = () => {
      lifetime?.removeEventListener("abort", close);
      owned.delete(receiver);
      receiver.onmessage = null;
      receiver.close();
      for (const [response, request] of pending) {
        request.abort();
        response.onmessage = null;
        response.postMessage(["REJECT", serializeError(rpcAborted())]);
        response.close();
      }
      pending.clear();
    };
    lifetime?.addEventListener("abort", close, { once: true });
    receiver.onmessage = async event => {
      const [type, ...args] = event.data;
      const [response] = event.ports;
      if (type !== "CALL" || response === undefined) return;
      const request = new AbortController();
      pending.set(response, request);
      response.onmessage = message => {
        if (Array.isArray(message.data) && message.data[0] === "ABORT") request.abort();
      };
      response.start();
      try {
        const result = await handler.apply({ signal: request.signal }, args);
        if (pending.has(response)) response.postMessage(["RESOLVE", result]);
      }
      catch (error) { if (pending.has(response)) response.postMessage(["REJECT", serializeError(error)]); }
      finally {
        if (pending.delete(response)) { response.onmessage = null; response.close(); }
        onSettled?.();
      }
    };
    receiver.start();
    if (lifetime?.aborted) close();
    return close;
  }

  function exposeRequest(handler, owned, lifetime) {
    const { port1: receiver, port2: transferred } = new MessageChannel();
    serveRequest(receiver, handler, owned, lifetime);
    return transferred;
  }

  function exposeGenerator(handler, owned, lifetime) {
    const { port1: receiver, port2: transferred } = new MessageChannel();
    owned.add(receiver);
    const groups = new Set();
    const close = () => {
      lifetime?.removeEventListener("abort", close);
      owned.delete(receiver);
      receiver.onmessage = null;
      receiver.close();
      for (const release of groups) release();
      groups.clear();
    };
    lifetime?.addEventListener("abort", close, { once: true });
    receiver.onmessage = event => {
      const [type, ports, payload] = event.data;
      if (type !== "GENERATOR_GENERATE") return;
      // Install every endpoint before running initialization. A failed runtime
      // is then delivered through next instead of leaving its no-timeout RPC idle.
      const initialized = Promise.resolve().then(() => {
        lifetime?.throwIfAborted();
        return handler(payload);
      }).then(
        iterator => ({ iterator }), error => ({ error }),
      );
      const methods = { next: (iterator, argument) => iterator.next(argument),
        return: (iterator, argument) => iterator.return?.(argument) ?? { done: true, value: undefined },
        throw: (iterator, error) => iterator.throw?.(error) ?? Promise.reject(error),
        // Disposing a generator ends event iteration; the interactive document
        // belongs to requestMcpAppsResourceTeardown, not this port group.
        asyncDispose: iterator => iterator.return?.() };
      const releases = [];
      const completed = new Set();
      const release = () => {
        groups.delete(release);
        for (const dispose of releases) dispose();
      };
      groups.add(release);
      for (const [name, port] of Object.entries(ports)) releases.push(serveRequest(port,
        async argument => {
          const result = await initialized;
          if ("error" in result) throw result.error;
          return methods[name](result.iterator, argument);
        }, owned, lifetime, () => {
          completed.add(name);
          // AVkf closes this group after both finally requests have replied.
          if (completed.has("asyncDispose") && completed.has("return")) release();
        }));
    };
    receiver.start();
    if (lifetime?.aborted) close();
    return transferred;
  }

  function initializeSandbox(target) {
    const owned = new Set();
    const lifetime = new AbortController();
    const { port1: reply, port2: replyPort } = new MessageChannel();
    let hostPorts = null;
    const waiting = new Set();
    reply.onmessage = event => {
      hostPorts = event.data;
      reply.onmessage = null;
      reply.close();
      for (const waiter of waiting) waiter.resolve(hostPorts);
    };
    const waitForHostPorts = signal => {
      if (signal.aborted) return Promise.reject(rpcAborted());
      if (hostPorts !== null) return Promise.resolve(hostPorts);
      return new Promise((resolve, reject) => {
        const finish = (callback, value) => {
          waiting.delete(waiter);
          signal.removeEventListener("abort", abort);
          callback(value);
        };
        const abort = () => finish(reject, rpcAborted());
        const waiter = { resolve: ports => finish(resolve, ports), reject: error => finish(reject, error) };
        waiting.add(waiter);
        signal.addEventListener("abort", abort, { once: true });
      });
    };
    const hostCall = async (name, args, signal = lifetime.signal) => {
      const ports = await waitForHostPorts(signal);
      const port = ports[name];
      if (port === undefined) throw Error("Inline visualizations cannot call tools");
      return remoteCall(port, args, { signal });
    };
    const runtime = target.MiniCodeVisualizationRuntime.create(target, hostCall);
    const handlers = {
      navigate: () => Promise.reject(Error("Inline visualizations cannot call tools")),
      notifyMcpAppsHostContext: ({ hostContext }) => runtime.setGlobals({ hostContext }),
      notifyMcpAppsToolCancelled: payload => runtime.setGlobals({ toolCancelled: payload }),
      notifyMcpAppsToolInput: ({ input }) => runtime.setGlobals({ toolInput: input }),
      notifyMcpAppsToolResult: ({ result }) => runtime.setGlobals({ toolOutput: result }),
      requestMcpAppsResourceTeardown: () => runtime.dispose(),
      setAdditionalGlobals: ({ additionalGlobals }) => runtime.setGlobals(additionalGlobals),
      setSafeArea: ({ safeArea }) => runtime.setGlobals({ safeArea }),
      setTheme: ({ theme }) => runtime.setTheme(theme),
      setWidgetData: payload => runtime.setGlobals(payload),
      setWidgetView: payload => runtime.setGlobals(payload),
    };
    const ports = Object.fromEntries(REQUIRED.map(name => [name, name === "runWidgetCode"
      ? exposeGenerator(payload => runtime.run(payload), owned, lifetime.signal)
      : exposeRequest(handlers[name], owned, lifetime.signal)]));
    const dispose = () => {
      target.removeEventListener("pagehide", dispose);
      runtime.dispose(); lifetime.abort();
      reply.onmessage = null;
      reply.close();
      for (const waiter of waiting) waiter.reject(rpcAborted());
      for (const port of owned) port.close();
      owned.clear();
      if (hostPorts !== null) for (const port of Object.values(hostPorts)) port.close();
    };
    target.addEventListener("pagehide", dispose, { once: true });
    try {
      target.postMessage({ type: "init", ports, replyPort }, target.location.origin,
        [...Object.values(ports), replyPort]);
    } catch (error) {
      dispose();
      for (const port of Object.values(ports)) port.close();
      replyPort.close();
      throw error;
    }
    return { runtime };
  }

  if (typeof module === "object" && module.exports) module.exports = { initializeSandbox, remoteCall, exposeGenerator };
  else initializeSandbox(window);
})();
