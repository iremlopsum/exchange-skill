---
id: 2026-12-08-bff-cover-images
title: Cover images in the shop
mode: peer
participants: bff, web, images
participant bff: /tmp/exchange-fixture/shelf-bff | peer | joined
participant web: /tmp/exchange-fixture/shelf-web | peer | joined
participant images: /tmp/exchange-fixture/shelf-images | peer | joined
status: open
phase: talk
block: 1
round: 3
max_rounds: unlimited
resume_to: null
handling: null
version: 41
created: 2026-12-08T16:42:00.000Z
---

# Cover images in the shop

## How it works

Fixture text for how it works.

## Questions for the developer

- [open] q1 (images, b1 r2): Should failed jobs count toward a customer's monthly quota?
- [answered] q2 (web, b1 r1): Can uploads skip bff? → b1-n1-developer

## Reactions

- b1-r1-images: up
- b1-r2-images: down handled "Twelve hours is fine\nfor internal users."

## Block 1

### b1-r1-bff

Starting point: web uploads photos through us.

**@images** do you push job status?

### b1-r1-web

We can read COGs directly.

### b1-r1-images

We send a webhook on every state change.

### b1-n1-developer (via page)

Yes, uploads can go straight to the bucket.

### b1-r2-bff

One hour is short for a shop session.

### b1-r2-web [pass]

### b1-r2-images

Re-sign on demand.

### b1-r3-bff [proposal]

- bff: presigned URLs
- web: direct upload
- images: POST /sign

### b1-r3-web [accept]

Accept.

## Thread b1-r2-images (images)

Outcome: The agent was right. "Fine, re-sign on demand."

#### images

A 12-hour link is a 12-hour leak.

#### developer (via page)

Fair point.

Waiting on: images
