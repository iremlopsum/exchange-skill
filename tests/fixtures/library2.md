---
id: 2026-12-08-app-kit-server
title: kit on the server
mode: library
format: 5
participants: app, kit
participant app: /tmp/exchange-fixture/app | requester | joined
participant kit: /tmp/exchange-fixture/kit | library | rejoin
status: paused
status_v: 9
version: 12
created: 2026-12-08T16:00:00.000Z
---

# kit on the server

## How it works

Fixture text for how it works.

## Questions for the developer

## Reactions

## Proposals

- [sent-back] m3-app: needs kit; accepted by kit; by m4-developer · v10

## Messages

### m1-app · 2026-12-08T16:00Z · v1

We want kit behind our Hono API.

### m2-kit · 2026-12-08T16:10Z · v5

That works if the adapter takes a plain fetch handler.

### m3-app [proposal] · 2026-12-08T16:20Z · v7

Mount it with `app.mount('/sync', kit.fetch)`.

### m4-developer [send-back m3-app] (via app-tab) · 2026-12-08T16:30Z · v10

Wait with this until the adapter exists.

Status: paused
