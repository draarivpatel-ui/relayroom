# RelayRoom Devpost Submission

## Elevator pitch

RelayRoom turns one browser tab into a four-device relay room where every join, message, heartbeat, eviction and replay lands in one deterministic ordered log. It makes distributed-systems behavior visible, testable and judgeable without a server.

## Links

- Live Demo URL: https://aariv.xyz/relayroom/
- Repo URL: https://github.com/draarivpatel-ui/relayroom

## 30-second Judge Demo Script

0:00 to 0:06 - Open the live demo and press **Run 30s Judge Demo** above the fold. Read the one-sentence problem frame: teams hurt when ordering, eviction and replay failures stay invisible.

0:06 to 0:18 - Read the live proof card as it fills with computed metrics from the real RelayEngine run: thirty virtual seconds, strict sequence growth, accepted and rejected writes, one stale eviction, rejoin replay and audit violations.

0:18 to 0:27 - Point to the decision highlights under the metrics. The card quotes the exact eviction sequence, silence duration, replay window and audit result rather than a canned score.

0:27 to 0:30 - Scroll once into the Relay Stream and Message Lab and explain that the same deterministic engine powers every control below. The deep dive script remains available for a full minute.

## 60-second Judge Demo Script

0:00 to 0:08 - Open the live demo. Point out the Local Simulation badge, the six-character room code tiles, and the four devices in the Virtual Client Grid: Orchid, Maple, Juniper and Cobalt.

0:08 to 0:18 - Set Speed to 4x, press Stall on Orchid, and watch the Relay Stream record a stale leave after the ttl window. Press Rejoin on Orchid and explain that the sender sequence starts fresh while the global log order never resets.

0:18 to 0:30 - In Message Lab, choose Eviction Preset and press Run All Steps. Read the Decision Trace: accepted joins and sends, the clock advance, the stale sweep and the exact sequence numbers in the Lab Stream.

0:30 to 0:40 - In Code Validator, type the displayed room code and show Format, Charset and Checksum passing. Press Run The Sweep and point to 1,000 generated codes and 6,000 rejected single-character mutations.

0:40 to 0:53 - In Protocol Stress and Space-Time Lab, choose Spoofed Seq Rejection and press Re-run Scenarios. Compare Accepted, Rejected, Top Rejection and Violations in the table, then focus an event node in the Space-Time Diagram.

0:53 to 1:00 - Press Verify And Tamper in Audited Export. The same SHA-256 digest stamps the JSON, CSV and Markdown exports, and the tamper half of the demo shows the digest catching one changed metric. Close on the honest transport note: this build has no server and no network calls.

## Inspiration

Distributed-systems demos often ask the audience to trust invisible ordering, eviction and replay behavior. RelayRoom was inspired by the opposite goal: make every invariant inspectable in the open, with a log that a judge can watch, replay, export and independently test.

## What it does

RelayRoom simulates four devices sharing one room code. The deterministic engine assigns strictly increasing global sequence numbers and per-sender counters, sends heartbeats, evicts clients silent beyond the ttl, and replays exact log windows for rejoining clients. The page adds a scriptable Message Lab, a checksum room-code validator, a live analytics audit, five protocol fault scenarios, a keyboard-focusable space-time diagram and digest-stamped exports.

## How we built it

The project is a static single-page app with vanilla HTML, CSS and JavaScript modules. `engine.js` is a pure deterministic event-log core with no timers and no network. `app.js` supplies the in-page scheduler and device actors. `analytics.js` audits traffic, threads, evictions and coverage. `protocol-lab.js` runs fault scenarios, builds the space-time model, implements SHA-256 in dependency-free JavaScript and encodes shareable `#rr=` state. The `node:test` suite exercises the pure engine and the DOM wiring through a local shim.

## Challenges we ran into

The hardest problem was keeping concurrency understandable without hiding the hard parts. A virtual clock had to stay deterministic while still feeling alive. Replay copies needed to be useful without allowing mutation of the frozen log. The UI also had to explain rejections and evictions precisely instead of rendering a pretty but unverifiable message feed.

## Accomplishments that we're proud of

- The append-only log, sender counters, ttl eviction and replay behavior are all testable from the page itself.
- The repository documentation records 434 passing `node:test` tests after the last verified run, with no package install and no network required.
- The room-code sweep checks 1,000 generated codes and 6,000 single-character mutations in the browser.
- The protocol lab turns fault injection into evidence: comparator rows, a space-time diagram and one digest across JSON, formula-safe CSV and Markdown exports.
- The interface is keyboard operable, locally scoped and honest about being a simulation rather than a live backend.

## What we learned

A small protocol becomes much easier to reason about when the user interface, the engine and the auditor all share the same frozen event log. Deterministic time is not just a testing trick; it is also a teaching tool because every demo can be repeated exactly.

## What's next

Add the WebSocket transport that the current architecture anticipates, first as a local echo server and then as a real multi-browser room. Later steps are persistent room snapshots, operator-defined fault schedules and side-by-side comparison of two exported audit bundles.

## Assistance disclosure

Machine intelligence coding assistance helped draft repetitive implementation and documentation text during preparation. Aariv Patel directed the scope, reviewed and edited the output, and verified the final behavior and claims against the repository.

## Local verification

Exact test command:

```bash
npm test
```

Run the page locally:

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080/`.
