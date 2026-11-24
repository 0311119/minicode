---
name: computer-use
description: Work with running macOS or Windows applications using MiniCode's independent computer runtime.
---

Use the configured `cua_repl` tool. Its `cua` object is supplied by MiniCode; do not import an OpenAI native package or launch a helper yourself.

Start with `await cua.getState()` and select an exact returned running window with `await cua.getApp({window_id})`. Follow the documentation returned by that runtime. Take a screenshot of the selected window before deciding coordinates. Perform one input action, then observe that same window again. Keep each screenshot and input associated with its actual selected target and turn.

This runtime supports windows on the captured macOS or Windows receiving host, screenshots, clicks, text, key chords and scrolling. On macOS, `app.getState()` also returns the actual Accessibility tree, Command uses `META`/`CMD`, and screenshot coordinates are mapped to macOS points by the native receiver. Take a fresh screenshot after the window moves or resizes. App approval and macOS Accessibility/Screen Recording permissions are separate requirements. It does not provide a browser API, app launch or Linux control. Follow the platform documentation returned by the real receiver; do not substitute whole-desktop capture for an unavailable window image.

Respect the user's instruction about which applications may be controlled. When the user prohibits computer control, do not call computer tools. Stop immediately when the user interrupts. Do not automate authentication, password managers or security permission dialogs. Keep unsubmitted user content intact and do not execute terminal commands through application UI.
