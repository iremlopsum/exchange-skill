---
id: 2026-12-08-bff-cover-images
title: Cover images in the shop
mode: peer
format: 5
participants: bff, web, images
participant bff: /tmp/exchange-fixture/shelf-bff | peer | joined
participant web: /tmp/exchange-fixture/shelf-web | peer | joined
participant images: /tmp/exchange-fixture/shelf-images | peer | joined
status: open
status_v: 6
version: 41
created: 2026-12-08T16:42:00.000Z
---

# Cover images in the shop

## How it works

Fixture text for how it works.

## Questions for the developer

- [open] q1 (images, after m3-images): Should failed jobs count toward a customer's monthly quota?
- [answered] q2 (web, after m2-web): Can uploads skip bff? → m4-developer

## Reactions

- m2-web: up · v9
- m6-web: down handled "Twelve hours is fine\nfor internal users." · v20
- m16-bff: down pending · v38

## Proposals

- [approved] m7-bff: needs web, images; accepted by web, images; by m10-developer · v25
- [countered] m11-web: needs bff, images; accepted by bff; by m12-images · v28
- [waiting] m13-images: needs bff, web; accepted by bff, web · v32
- [open] m16-bff: needs web, images; accepted by — · v36

## Messages

### m1-bff · 2026-12-08T16:42Z · v1

Starting point: web uploads photos through us.

**@images** do you push job status?

### m2-web · 2026-12-08T16:50Z · v4

We can read COGs directly.

### m3-images · 2026-12-08T16:58Z · v6

We send a webhook on every state change.

### m4-developer (via page) · 2026-12-08T17:03Z · v11

Yes, uploads can go straight to the bucket.

### m5-images [later m4-developer] · 2026-12-08T17:04Z · v12

Busy with the signing endpoint; I'll answer m4 after it.

### m6-web [re m3-images] · 2026-12-08T17:10Z · v15

Twelve hours is a long time for a signed link.

### m7-bff [proposal] · 2026-12-08T17:20Z · v21

- bff: presigned URLs
- web: direct upload
- images: POST /sign

### m8-web [accept m7-bff] · 2026-12-08T17:22Z · v22

### m9-images [accept m7-bff] · 2026-12-08T17:25Z · v23

Accept.

### m10-developer [approve m7-bff] (via page) · 2026-12-08T17:30Z · v25

### m11-web [proposal] · 2026-12-08T17:40Z · v27

Poll the job every 5 seconds.

### m12-images [counter m11-web] · 2026-12-08T17:42Z · v28

Polling costs us a query per tab; use the webhook.

### m13-images [proposal] · 2026-12-08T17:50Z · v30

Webhook on every state change, batched per minute.

### m14-bff [accept m13-images] · 2026-12-08T17:52Z · v31

### m15-web [accept m13-images] · 2026-12-08T17:55Z · v32

### m16-bff [proposal] · 2026-12-08T18:05Z · v36

Sign links for one hour.

### m17-web [ack m6-web] · 2026-12-08T18:10Z · v40

I'll re-sign on demand instead of a long expiry.

## Thread m4-developer (images) · v18

Outcome: The agent was right. "Fine, re-sign on demand."

#### images · 2026-12-08T17:12Z · v16

A 12-hour link is a 12-hour leak.

#### developer (via page) · 2026-12-08T17:14Z · v17

Fair point.

## Thread m16-bff (bff) · v39

#### bff · 2026-12-08T18:12Z · v39

One hour is short for a shop session.

Status: open
