---
read_if:
  - you choose browser support, browser CI coverage, or a performance reference for Deadvox
  - you change a browser-specific performance design or desktop-shell browser runtime
tags: [deadvox, browser, chromium, performance, ci]
---

# 14. Chromium target browser

**Status:** accepted.

## Decision

Chromium is Deadvox's target browser and performance reference, including Electron and CEF. Browser CI covers Chromium.

Firefox and Safari are best-effort browsers: the game should load, but they receive no browser-CI shard, do not constrain performance designs, and browser-specific defects are fixed only when cheap.

## Reasons

Development and every performance trace run in Chromium. Firefox lacks parallel shader compilation, so treating it as a performance target forced designs around compilation that blocks the main thread. Electron and CEF ship Chromium, keeping desktop builds on the target path.
