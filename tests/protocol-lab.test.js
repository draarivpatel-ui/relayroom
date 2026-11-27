// Protocol lab tests: the five fault scenarios against the real engine,
// the space-time model, the pure JS SHA-256 (checked against node:crypto),
// the audited exporter, the #rr= bookmark codec, the in-page self tests and
// the live DOM wiring through the vm shim.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  CODE_ALPHABET,
  HEARTBEAT_TTL_MS,
  LAB_CLIENTS,
  RelayEngine,
  charValue,
  createRng,
  generateRoomCode,
  validateRoomCode
} from "../engine.js";
import {
  PROTOCOL_LANES,
  PROTOCOL_ROOM,
  HASH_PREFIX,
  auditCacheSize,
  auditRecord,
  buildAuditPayload,
  buildSpaceTimeModel,
  canonicalJson,
  compareFaultScenarios,
  csvCell,
  decodeHashState,
  encodeHashState,
  exportAuditCSV,
  exportAuditJSON,
  exportAuditMarkdown,
  listFaultScenarios,
  protocolStateKey,
  reasonCategory,
  runFaultScenario,
  runSelfTests,
  scenarioExportRows,
  sha256Hex,
  tamperAuditJSON,
  utf8Bytes,
  verifyAuditJSON
} from "../protocol-lab.js";
import { parsePage, makeDom, runAppModule, repoRoot } from "./helpers/dom.js";

const PAGE = parsePage("index.html");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function boot() {
  const env = makeDom(PAGE);
  await runAppModule(env);
  // initProtocolLab lazy-loads the module; let that microtask land.
  await flush();
  await flush();
  return env;
}

/* ------------------------------ sha-256 ------------------------------- */

const SHA_KATS = [
  "",
  "abc",
  "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
  "The quick brown fox jumps over the lazy dog",
  "The quick brown fox jumps over the lazy dog."
];

for (const input of SHA_KATS) {
  test(`sha256 KAT: ${JSON.stringify(input.slice(0, 24))}`, () => {
    const expected = createHash("sha256").update(input, "utf8").digest("hex");
    assert.equal(sha256Hex(input), expected);
  });
}

test("sha256 KAT: one million lowercase a", () => {
  const input = "a".repeat(1000000);
  const expected = createHash("sha256").update(input, "utf8").digest("hex");
  assert.equal(sha256Hex(input), expected);
  assert.equal(sha256Hex(input), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
});

// Padding boundary lengths: messages that land on, under and over the 64
// byte block edge are where one pass hash implementations usually break.
for (const length of [54, 55, 56, 57, 62, 63, 64, 65, 66, 118, 119, 120, 121, 127, 128, 129, 255, 256]) {
  test(`sha256 parity at ${length} bytes`, () => {
    const input = "x".repeat(length);
    assert.equal(sha256Hex(input), createHash("sha256").update(input).digest("hex"));
  });
}

const PARITY_STRINGS = [
  "RelayRoom", "4DA6UW", "{}", "[]", "null", "0", "false",
  "room code", "stale-ttl-eviction", "#rr=1|clean-interleave|10000|-|4DA6UW",
  "line one\nline two", "tab\there", "quote \"inside\"", "comma,inside",
  "café", "naïve", "über", "grüße", "日本語", "한국어", "emoji text",
  "snowman", "ÀÉÎÕÛ", "ß", "ﬀ ligature", "long ".repeat(300)
];

for (const [index, input] of PARITY_STRINGS.entries()) {
  test(`sha256 node parity vector ${index}: ${JSON.stringify(input.slice(0, 20))}`, () => {
    assert.equal(sha256Hex(input), createHash("sha256").update(input, "utf8").digest("hex"));
  });
}

test("sha256 accepts byte arrays and byte iterables", () => {
  const text = "abc";
  const bytes = utf8Bytes(text);
  assert.equal(sha256Hex(bytes), sha256Hex(text));
  assert.equal(sha256Hex(new Uint8Array(bytes)), sha256Hex(text));
  assert.equal(sha256Hex(new Set(bytes)), sha256Hex(text));
});

test("sha256 masks non byte entries into the byte lane", () => {
  const a = sha256Hex([257, 1, 2]);
  const b = sha256Hex([1, 1, 2]);
  assert.equal(a, b, "257 is masked to 1, so the digests agree");
  assert.equal(sha256Hex([-1]), sha256Hex([255]));
});

test("sha256 of null and undefined digest the empty byte string", () => {
  assert.equal(sha256Hex(null), sha256Hex(""));
  assert.equal(sha256Hex(undefined), sha256Hex(""));
});

test("sha256 output is always 64 lowercase hex characters", () => {
  for (const input of ["", "a", "relay", "x".repeat(500)]) {
    assert.match(sha256Hex(input), /^[0-9a-f]{64}$/);
  }
});

/* ---------------------------- utf8 bytes ------------------------------ */

test("utf8Bytes encodes ASCII as single bytes", () => {
  assert.deepEqual(utf8Bytes("abc"), [97, 98, 99]);
});

test("utf8Bytes encodes a two byte code point", () => {
  assert.deepEqual(utf8Bytes("é"), [0xc3, 0xa9]);
});

test("utf8Bytes encodes a three byte code point", () => {
  assert.deepEqual(utf8Bytes("中"), [0xe4, 0xb8, 0xad]);
});

test("utf8Bytes encodes a surrogate pair as four bytes", () => {
  const bytes = utf8Bytes("😀");
  assert.equal(bytes.length, 4);
  assert.equal(bytes[0] >> 4, 0xf);
});

test("utf8Bytes of a lone surrogate stays deterministic", () => {
  const lone = String.fromCharCode(0xd800);
  assert.equal(utf8Bytes(lone).length, 3);
  assert.equal(sha256Hex(lone), sha256Hex(lone));
});

test("utf8Bytes of empty and non string input", () => {
  assert.deepEqual(utf8Bytes(""), []);
  assert.deepEqual(utf8Bytes(42), utf8Bytes("42"));
});

/* --------------------------- canonicalJson ---------------------------- */

test("canonicalJson sorts object keys at every depth", () => {
  const a = canonicalJson({ b: 1, a: { d: 2, c: 3 } });
  const b = canonicalJson({ a: { c: 3, d: 2 }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"c":3,"d":2},"b":1}');
});

test("canonicalJson keeps array order and compact separators", () => {
  assert.equal(canonicalJson([3, 1, 2]), "[3,1,2]");
  assert.equal(canonicalJson({ x: [true, null, "s"] }), '{"x":[true,null,"s"]}');
});

test("canonicalJson maps non finite numbers to null", () => {
  assert.equal(canonicalJson({ a: NaN, b: Infinity, c: -Infinity }), '{"a":null,"b":null,"c":null}');
});

test("canonicalJson drops undefined and functions like JSON.stringify", () => {
  assert.equal(canonicalJson({ a: undefined, b: () => 1, c: 2 }), '{"c":2}');
});

test("canonicalJson strings escape exactly like JSON.stringify", () => {
  assert.equal(canonicalJson({ s: 'a"b\n' }), JSON.stringify({ s: 'a"b\n' }));
});

test("canonicalJson handles primitives and null", () => {
  assert.equal(canonicalJson(null), "null");
  assert.equal(canonicalJson(7), "7");
  assert.equal(canonicalJson(-0), "0");
  assert.equal(canonicalJson("hi"), '"hi"');
  assert.equal(canonicalJson(false), "false");
});

test("canonicalJson is deterministic across repeated calls", () => {
  const value = { z: [1, { y: 2, x: 3 }], a: "room" };
  assert.equal(canonicalJson(value), canonicalJson(value));
});

/* ------------------------- reason categories --------------------------- */

test("reasonCategory buckets every shipped rejection shape", () => {
  const cases = [
    ["The room code is not valid, so nobody can join.", "invalid-room-code"],
    ["orchid is already in the room.", "duplicate-join"],
    ["ghost is not in the room.", "not-in-room"],
    ["A client id is required.", "missing-client-id"],
    ["A label is a string of at most 64 characters.", "field-too-long"],
    ["replyTo must be the sequence of an earlier send, got 9.", "bad-reply-target"],
    ["Unknown op teleport.", "unknown-op"],
    ["Malformed step: each step must be an object with an op.", "malformed-step"],
    ["Unknown message kind worm.", "unknown-kind"],
    ["Message text is required.", "missing-text"],
    ["something brand new", "other"],
    ["", "other"],
    [null, "other"],
    [42, "other"]
  ];
  for (const [reason, expected] of cases) {
    assert.equal(reasonCategory(reason), expected, `${JSON.stringify(reason)} misclassified`);
  }
});

/* --------------------------- scenario suite ---------------------------- */

test("the suite ships exactly the five documented scenarios", () => {
  const list = listFaultScenarios();
  assert.deepEqual(
    list.map((s) => s.id),
    ["clean-interleave", "stale-ttl-eviction", "partition-rejoin-replay", "spoofed-seq-rejection", "code-typo-storm"]
  );
  for (const scenario of list) {
    assert.ok(scenario.title.length > 0);
    assert.ok(scenario.blurb.length > 0);
  }
});

test("compareFaultScenarios returns all five results in order", () => {
  const results = compareFaultScenarios({ ttlMs: 10000 });
  assert.equal(results.length, 5);
  assert.ok(results.every((r) => r.ok));
});

for (const id of ["clean-interleave", "stale-ttl-eviction", "partition-rejoin-replay", "spoofed-seq-rejection", "code-typo-storm"]) {
  test(`scenario ${id} is deterministic across runs`, () => {
    const a = runFaultScenario(id, { ttlMs: 9000 });
    const b = runFaultScenario(id, { ttlMs: 9000 });
    const strip = ({ log, trace, ...rest }) => rest;
    assert.equal(canonicalJson(strip(a)), canonicalJson(strip(b)));
  });

  test(`scenario ${id} produces a strict +1 sequence the auditor accepts`, () => {
    const result = runFaultScenario(id, { ttlMs: 9000 });
    assert.equal(result.monotonic, true, `${id} sequence is not strictly +1`);
    assert.equal(result.auditViolations, 0, `${id} has ${result.auditViolations} audit violations`);
    assert.equal(result.lastSeq, result.events > 0 ? result.events : 0);
  });
}

for (const hostile of ["not-a-scenario", "", "__proto__", "constructor", "clean-interleave; drop", "CLEAN-INTERLEAVE"]) {
  test(`runFaultScenario fails closed on ${JSON.stringify(hostile)}`, () => {
    const result = runFaultScenario(hostile);
    assert.equal(result.ok, false);
    assert.match(result.reason, /Unknown scenario/);
  });
}

for (const hostile of [null, undefined, 42, {}, [], NaN]) {
  test(`runFaultScenario fails closed on ${String(hostile)}`, () => {
    const result = runFaultScenario(hostile);
    assert.equal(result.ok, false);
  });
}

/* --------------------------- clean interleave -------------------------- */

test("clean-interleave: every step is accepted, nothing rejected", () => {
  const r = runFaultScenario("clean-interleave");
  assert.equal(r.steps, 16);
  assert.equal(r.accepted, 16);
  assert.equal(r.rejected, 0);
  assert.equal(r.reasonHistogram.length, 0);
  assert.equal(r.events, 14);
  assert.equal(r.evictions.count, 0);
  assert.equal(r.replay.returned, 0);
});

test("clean-interleave: reply and ack arrows resolve to real sends", () => {
  const r = runFaultScenario("clean-interleave");
  const replies = r.log.filter((e) => e.type === "send" && (e.kind === "reply" || e.kind === "ack"));
  assert.equal(replies.length, 3);
  for (const reply of replies) {
    const parent = r.log.find((e) => e.seq === reply.replyTo);
    assert.ok(parent, `reply seq ${reply.seq} points at a missing event`);
    assert.equal(parent.type, "send");
  }
});

/* -------------------------- stale ttl eviction ------------------------- */

test("stale-ttl-eviction evicts exactly cobalt at the default ttl", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
  assert.deepEqual(r.evictions.ids, ["cobalt"]);
  assert.deepEqual(r.evictions.expected, ["cobalt"]);
  assert.equal(r.evictions.precision, 1);
  assert.deepEqual(r.evictions.falsePositives, []);
  assert.deepEqual(r.evictions.misses, []);
});

test("stale-ttl-eviction: the evicted lane was silent for more than the ttl", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
  const leave = r.log.find((e) => e.type === "leave" && e.reason === "stale");
  assert.equal(leave.clientId, "cobalt");
  assert.ok(leave.silentForMs > 10000, `silence ${leave.silentForMs} should exceed the ttl`);
  assert.equal(r.evictions.overTtlCount, 1);
  assert.equal(r.evictions.withinTtlCount, 0);
});

test("stale-ttl-eviction: the survivors stayed and a send from the evicted lane was refused", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
  assert.equal(r.rejected, 1);
  assert.equal(r.reasonHistogram[0].reason, "not-in-room");
  const refused = r.trace.find((entry) => !entry.ok);
  assert.equal(refused.op, "send");
  assert.equal(refused.step, 23);
  assert.match(refused.reason, /cobalt is not in the room/);
});

test("stale-ttl-eviction: cobalt rejoins and replays the missed window", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
  assert.equal(r.replay.returned, 6);
  assert.equal(r.replay.expectedCount, 6);
  assert.equal(r.replay.complete, true);
  assert.deepEqual(r.replay.seqs, [16, 17, 18, 19, 20, 21]);
});

for (const ttl of [3000, 4000, 7000, 12500, 16000, 30000, 60000]) {
  test(`stale-ttl-eviction still singles out cobalt at ttl ${ttl}`, () => {
    const r = runFaultScenario("stale-ttl-eviction", { ttlMs: ttl });
    assert.deepEqual(r.evictions.ids, ["cobalt"], `ttl ${ttl} evicted the wrong lanes`);
    assert.equal(r.evictions.precision, 1);
  });
}

for (const ttl of [1, 1000, 2999]) {
  test(`a ttl of ${ttl} evicts the whole room at the first sweep`, () => {
    const r = runFaultScenario("stale-ttl-eviction", { ttlMs: ttl });
    assert.deepEqual(new Set(r.evictions.ids), new Set(PROTOCOL_LANES));
    assert.deepEqual(new Set(r.evictions.expected), new Set(PROTOCOL_LANES));
    assert.equal(r.evictions.precision, 1);
    assert.equal(r.replay.complete, true, "cobalt still replays after rejoining");
  });
}

test("a zero ttl evicts every lane at the first sweep", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: 0 });
  assert.deepEqual(new Set(r.evictions.ids), new Set(PROTOCOL_LANES));
  assert.equal(r.evictions.precision, 1);
});

test("a negative ttl evicts every lane and expected tracks it", () => {
  const r = runFaultScenario("stale-ttl-eviction", { ttlMs: -250 });
  assert.deepEqual(new Set(r.evictions.ids), new Set(PROTOCOL_LANES));
  assert.deepEqual(new Set(r.evictions.expected), new Set(PROTOCOL_LANES));
});

test("non finite ttl falls back to the engine default", () => {
  for (const hostile of [NaN, Infinity, -Infinity, "huge", {}]) {
    const r = runFaultScenario("stale-ttl-eviction", { ttlMs: hostile });
    assert.equal(r.ttlMs, HEARTBEAT_TTL_MS, `${String(hostile)} did not fall back`);
    assert.deepEqual(r.evictions.ids, ["cobalt"]);
  }
});

/* ------------------------ partition rejoin replay ----------------------- */

test("partition-rejoin-replay records the partition as a voluntary leave", () => {
  const r = runFaultScenario("partition-rejoin-replay");
  const leave = r.log.find((e) => e.type === "leave");
  assert.equal(leave.clientId, "maple");
  assert.equal(leave.reason, "partition");
  assert.equal(r.evictions.count, 0, "a partition is not a stale eviction");
});

test("partition-rejoin-replay hands maple exactly the missed window", () => {
  const r = runFaultScenario("partition-rejoin-replay");
  assert.equal(r.replay.requestedFromSeq, 11);
  assert.equal(r.replay.first, 12);
  assert.equal(r.replay.last, 19);
  assert.equal(r.replay.returned, 8);
  assert.equal(r.replay.complete, true);
  assert.equal(r.replay.detached, true, "replayed events must be copies");
});

test("partition-rejoin-replay: maple sends after the replay at seq 20", () => {
  const r = runFaultScenario("partition-rejoin-replay");
  const last = r.log[r.log.length - 1];
  assert.equal(last.seq, 20);
  assert.equal(last.clientId, "maple");
  assert.equal(last.type, "send");
});

/* ------------------------- spoofed seq rejection ------------------------ */

test("spoofed-seq-rejection refuses all ten hostile steps", () => {
  const r = runFaultScenario("spoofed-seq-rejection");
  assert.equal(r.rejected, 10);
  assert.equal(r.accepted, 8);
  assert.equal(r.events, 7, "only the legitimate traffic may append");
});

test("spoofed-seq-rejection builds a correct reason histogram", () => {
  const r = runFaultScenario("spoofed-seq-rejection");
  const hist = Object.fromEntries(r.reasonHistogram.map((row) => [row.reason, row.count]));
  assert.equal(hist["not-in-room"], 3);
  assert.equal(hist["bad-reply-target"], 2);
  assert.equal(hist["duplicate-join"], 1);
  assert.equal(hist["malformed-step"], 1);
  assert.equal(hist["missing-text"], 1);
  assert.equal(hist["unknown-kind"], 1);
  assert.equal(hist["unknown-op"], 1);
  assert.equal(r.reasonHistogram[0].reason, "not-in-room");
});

test("spoofed-seq-rejection: the room is still healthy after the storm", () => {
  const r = runFaultScenario("spoofed-seq-rejection");
  const legitSends = r.log.filter((e) => e.type === "send");
  assert.equal(legitSends.length, 2);
  assert.equal(legitSends[0].text, "Legit note after the storm.");
  assert.equal(r.monotonic, true);
});

/* ---------------------------- code typo storm --------------------------- */

test("code-typo-storm: all 720 single character typos are rejected", () => {
  const r = runFaultScenario("code-typo-storm");
  assert.equal(r.checksum.codes, 120);
  assert.equal(r.checksum.uniqueCodes, 120);
  assert.equal(r.checksum.mutations, 720);
  assert.equal(r.checksum.rejected, 720);
  assert.equal(r.checksum.catchRate, 1);
  assert.equal(r.checksum.caught, true);
});

test("code-typo-storm: all mutated room joins are refused", () => {
  const r = runFaultScenario("code-typo-storm");
  assert.equal(r.checksum.joinAttempts, 24);
  assert.equal(r.checksum.joinsRejected, 24);
  assert.equal(r.checksum.joinsAccepted, 0);
});

test("code-typo-storm: the engine side of the scenario stays clean", () => {
  const r = runFaultScenario("code-typo-storm");
  assert.equal(r.accepted, 6);
  assert.equal(r.rejected, 0);
  assert.equal(r.events, 5);
});

/* ---------------------------- space time model -------------------------- */

test("the space time model lists the four lanes in lab order", () => {
  const model = buildSpaceTimeModel(runFaultScenario("clean-interleave"));
  assert.deepEqual(model.lanes, ["orchid", "maple", "juniper", "cobalt"]);
  assert.deepEqual(model.lanes, LAB_CLIENTS.map((c) => c.id));
});

for (const id of ["clean-interleave", "stale-ttl-eviction", "partition-rejoin-replay", "spoofed-seq-rejection", "code-typo-storm"]) {
  test(`space time model for ${id} has one node per logged event`, () => {
    const result = runFaultScenario(id);
    const model = buildSpaceTimeModel(result);
    assert.equal(model.eventCount, result.events);
    assert.equal(model.nodes.length, result.log.length);
    const seqs = model.nodes.map((n) => n.seq);
    assert.deepEqual(seqs, result.log.map((e) => e.seq));
  });
}

test("space time nodes carry seq, time, lane and a readable label", () => {
  const model = buildSpaceTimeModel(runFaultScenario("clean-interleave"));
  for (const node of model.nodes) {
    assert.ok(Number.isInteger(node.seq));
    assert.ok(Number.isFinite(node.time));
    assert.match(node.label, new RegExp(`#${node.seq}`));
    assert.ok(PROTOCOL_LANES.includes(node.lane));
    assert.ok(node.label.length > 8);
  }
});

test("note sends fan out an arrow to every other member lane", () => {
  const model = buildSpaceTimeModel(runFaultScenario("clean-interleave"));
  const first = model.nodes.find((n) => n.seq === 5);
  const firstArrows = model.arrows.filter((a) => a.seq === 5);
  assert.equal(firstArrows.length, 3, "the first note should reach three lanes");
  assert.deepEqual(new Set(firstArrows.map((a) => a.to)), new Set(["maple", "juniper", "cobalt"]));
  assert.ok(firstArrows.every((a) => a.from === "orchid"));
});

test("reply and ack arrows point at the parent author's lane", () => {
  const model = buildSpaceTimeModel(runFaultScenario("clean-interleave"));
  const ack = model.arrows.find((a) => a.seq === 7);
  assert.equal(ack.from, "orchid");
  assert.equal(ack.to, "maple", "the ack answers maple's send at seq 6");
  assert.equal(ack.kind, "ack");
  const reply = model.arrows.find((a) => a.seq === 8);
  assert.equal(reply.to, "orchid", "the reply answers orchid's send at seq 5");
});

test("stale scenario model has one cutoff and one silent span on cobalt", () => {
  const model = buildSpaceTimeModel(runFaultScenario("stale-ttl-eviction"));
  assert.equal(model.cutoffs.length, 1);
  assert.equal(model.cutoffs[0].lane, "cobalt");
  assert.ok(model.cutoffs[0].silentForMs > 10000);
  const silent = model.spans.find((s) => s.kind === "silent");
  assert.ok(silent);
  assert.equal(silent.lane, "cobalt");
  assert.equal(silent.toTime, model.cutoffs[0].time);
});

test("partition scenario model carries a replay span on maple", () => {
  const model = buildSpaceTimeModel(runFaultScenario("partition-rejoin-replay"));
  const span = model.spans.find((s) => s.kind === "replay");
  assert.ok(span, "replay span missing");
  assert.equal(span.lane, "maple");
  assert.equal(span.fromSeq, 12);
  assert.equal(span.toSeq, 19);
  assert.equal(span.count, 8);
});

test("model ticks climb to the max time and stay ordered", () => {
  const model = buildSpaceTimeModel(runFaultScenario("stale-ttl-eviction"));
  assert.ok(model.ticks.length >= 2);
  assert.equal(model.maxTime, 16000);
  assert.equal(model.ticks[0].time, 0);
  assert.equal(model.ticks[model.ticks.length - 1].time, 16000);
  for (let i = 1; i < model.ticks.length; i += 1) {
    assert.ok(model.ticks[i].time > model.ticks[i - 1].time);
    assert.match(model.ticks[i].label, /^\d+:\d{2}\.\d$/);
  }
});

test("buildSpaceTimeModel fails soft on hostile inputs", () => {
  for (const hostile of [null, undefined, 42, "x", {}, { log: "nope" }, { log: [null] }]) {
    const model = buildSpaceTimeModel(hostile);
    assert.ok(Array.isArray(model.nodes));
    assert.ok(Array.isArray(model.arrows));
  }
  const model = buildSpaceTimeModel({ log: [] });
  assert.equal(model.eventCount, 0);
  assert.equal(model.maxTime, 0);
});

test("the space time model is deterministic for the same result", () => {
  const result = runFaultScenario("partition-rejoin-replay");
  assert.equal(
    canonicalJson(buildSpaceTimeModel(result)),
    canonicalJson(buildSpaceTimeModel(result))
  );
});

test("heartbeat events land as pings, not arrows", () => {
  const model = buildSpaceTimeModel(runFaultScenario("stale-ttl-eviction"));
  const heartbeats = model.nodes.filter((n) => n.type === "heartbeat").length;
  assert.equal(model.pings.length, heartbeats);
  assert.equal(heartbeats, 13);
});

/* --------------------------- audited exporter --------------------------- */

function makeResults() {
  return compareFaultScenarios({ ttlMs: 10000, roomCode: PROTOCOL_ROOM });
}

function makeRecord(key, ttlMs = 10000) {
  return auditRecord(key, () => buildAuditPayload({
    state: { roomCode: PROTOCOL_ROOM, ttlMs, lane: "", scenario: "clean-interleave" },
    results: compareFaultScenarios({ ttlMs, roomCode: PROTOCOL_ROOM }),
    selected: "clean-interleave"
  }));
}

test("auditRecord caches one digest stamped payload per state key", () => {
  const a = makeRecord("test-cache-a");
  const b = makeRecord("test-cache-a");
  assert.equal(a, b, "the same key must return the same record object");
  assert.equal(a.digest, b.digest);
  const c = makeRecord("test-cache-b", 12000);
  assert.notEqual(c.digest, a.digest, "a different state needs a different digest");
});

test("auditRecord digest is the sha256 of the canonical payload", () => {
  const record = makeRecord("test-digest");
  assert.equal(record.digest, sha256Hex(record.canonical));
  assert.equal(record.canonical, canonicalJson(record.payload));
});

test("audit records are frozen", () => {
  const record = makeRecord("test-frozen");
  assert.equal(Object.isFrozen(record), true);
});

test("protocolStateKey changes with every state field", () => {
  const base = { roomCode: "AAAAAA", ttlMs: 10000, lane: "", scenario: "clean-interleave" };
  const key = protocolStateKey(base);
  assert.notEqual(protocolStateKey({ ...base, ttlMs: 12000 }), key);
  assert.notEqual(protocolStateKey({ ...base, lane: "orchid" }), key);
  assert.notEqual(protocolStateKey({ ...base, scenario: "spoofed-seq-rejection" }), key);
  assert.notEqual(protocolStateKey({ ...base, roomCode: "AAAAAB" }), key);
  assert.equal(protocolStateKey(base), key, "same state, same key");
});

test("buildAuditPayload is deterministic and carries every scenario", () => {
  const payload = buildAuditPayload({
    state: { roomCode: PROTOCOL_ROOM, ttlMs: 10000, lane: "", scenario: "clean-interleave" },
    results: makeResults(),
    selected: "clean-interleave"
  });
  assert.equal(payload.format, "relayroom-protocol-audit");
  assert.equal(payload.version, 1);
  assert.equal(payload.scenarios.length, 5);
  assert.equal(payload.deterministic, true);
  assert.equal(payload.transport, "local-simulation");
  const again = buildAuditPayload({
    state: { roomCode: PROTOCOL_ROOM, ttlMs: 10000, lane: "", scenario: "clean-interleave" },
    results: makeResults(),
    selected: "clean-interleave"
  });
  assert.equal(canonicalJson(payload), canonicalJson(again));
});

test("scenarioExportRows keeps only serializable metrics", () => {
  const rows = makeResults().map(scenarioExportRows);
  assert.equal(rows.length, 5);
  for (const row of rows) {
    const text = JSON.stringify(row);
    assert.ok(text.length > 20);
    assert.equal(row.scenario.length > 0, true);
    assert.equal(typeof row.monotonic, "boolean");
    assert.equal(row.monotonic, true);
  }
});

test("exportAuditJSON parses and carries the shared digest", () => {
  const record = makeRecord("json-out");
  const text = exportAuditJSON(record);
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, "relayroom-audit");
  assert.equal(parsed.sha256, record.digest);
  assert.equal(sha256Hex(canonicalJson(parsed.payload)), record.digest);
  assert.ok(text.endsWith("\n"));
});

test("verifyAuditJSON accepts a clean export and rejects everything else", () => {
  const record = makeRecord("verify");
  const good = exportAuditJSON(record);
  const v = verifyAuditJSON(good);
  assert.equal(v.ok, true);
  assert.equal(v.expected, v.actual);
  assert.equal(verifyAuditJSON(tamperAuditJSON(good)).ok, false);
  assert.equal(verifyAuditJSON("not json").ok, false);
  assert.equal(verifyAuditJSON("{}").ok, false);
  assert.equal(verifyAuditJSON(JSON.stringify({ payload: {}, sha256: "00" })).ok, false);
  const missing = JSON.stringify({ payload: { a: 1 } });
  assert.equal(verifyAuditJSON(missing).ok, false);
});

test("tamperAuditJSON flips exactly one accepted count", () => {
  const record = makeRecord("tamper");
  const good = JSON.parse(exportAuditJSON(record));
  const bad = JSON.parse(tamperAuditJSON(exportAuditJSON(record)));
  assert.equal(bad.payload.scenarios[0].accepted, good.payload.scenarios[0].accepted + 1);
  assert.equal(bad.payload.scenarios[1].accepted, good.payload.scenarios[1].accepted);
});

test("exportAuditCSV carries the digest in its provenance header", () => {
  const record = makeRecord("csv-out");
  const csv = exportAuditCSV(record);
  const lines = csv.trim().split("\n");
  assert.equal(lines[0], "# relayroom protocol audit");
  assert.equal(lines[1], `# sha256 ${record.digest}`);
  assert.match(lines[2], /^# room /);
  assert.match(lines[3], /^scenario,title,steps/);
  assert.equal(lines.length, 4 + 5);
});

test("exportAuditCSV has one data row per scenario with 14 cells", () => {
  const csv = exportAuditCSV(makeRecord("csv-rows"));
  const rows = csv.trim().split("\n").slice(4);
  assert.equal(rows.length, 5);
  for (const row of rows) assert.equal(row.split(",").length, 14);
});

test("exportAuditMarkdown ends with the shared digest", () => {
  const record = makeRecord("md-out");
  const md = exportAuditMarkdown(record);
  assert.match(md, /\| Scenario \| Steps \|/);
  assert.ok(md.includes(`sha256: ${record.digest}`));
  assert.equal((md.match(/\| [A-Z][a-zA-Z ]+\|/g) ?? []).length >= 5, true);
});

const CSV_DANGER = ["=CMD()", "+1+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd", "=2+3"];
for (const danger of CSV_DANGER) {
  test(`csvCell neutralizes formula trigger ${JSON.stringify(danger)}`, () => {
    const out = csvCell(danger);
    assert.ok(out.startsWith("'") || out.startsWith("\"'"), `${JSON.stringify(out)} lost its quote prefix`);
    assert.equal(out.startsWith("\"") ? out.slice(2, -1) : out.slice(1), danger);
  });
}

test("csvCell quotes commas, quotes and newlines", () => {
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("one\ntwo"), '"one\ntwo"');
  // The formula prefix is applied first, then the structural quoting wraps it.
  assert.equal(csvCell("=x,y"), '"\'=x,y"');
});

test("csvCell passes plain values and nulls through", () => {
  assert.equal(csvCell(42), "42");
  assert.equal(csvCell("clean-interleave"), "clean-interleave");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
  assert.equal(csvCell(true), "true");
});

test("one digest stamps the JSON, CSV and Markdown identically", () => {
  const record = makeRecord("parity");
  const json = exportAuditJSON(record);
  const csv = exportAuditCSV(record);
  const md = exportAuditMarkdown(record);
  assert.ok(json.includes(`"sha256": "${record.digest}"`));
  assert.ok(csv.includes(`# sha256 ${record.digest}`));
  assert.ok(md.includes(`sha256: ${record.digest}`));
});

/* ------------------------------ hash codec ------------------------------ */

test("encodeHashState emits the strict five field bookmark", () => {
  const hash = encodeHashState({
    scenario: "stale-ttl-eviction", ttlMs: 12000, lane: "cobalt", roomCode: PROTOCOL_ROOM
  });
  assert.equal(hash, `#rr=1|stale-ttl-eviction|12000|cobalt|${PROTOCOL_ROOM}`);
  assert.ok(hash.startsWith(HASH_PREFIX));
});

const ROUNDTRIP_STATES = [
  { scenario: "clean-interleave", ttlMs: 10000, lane: "", roomCode: PROTOCOL_ROOM },
  { scenario: "stale-ttl-eviction", ttlMs: 4000, lane: "cobalt", roomCode: PROTOCOL_ROOM },
  { scenario: "partition-rejoin-replay", ttlMs: 16000, lane: "maple", roomCode: "AAAAAA" },
  { scenario: "spoofed-seq-rejection", ttlMs: 1000, lane: "orchid", roomCode: PROTOCOL_ROOM },
  { scenario: "code-typo-storm", ttlMs: 60000, lane: "", roomCode: PROTOCOL_ROOM },
  { scenario: "clean-interleave", ttlMs: 33333, lane: "juniper", roomCode: "AAAAAA" }
];

for (const [index, state] of ROUNDTRIP_STATES.entries()) {
  test(`#rr= round trip ${index} restores every field`, () => {
    const encoded = encodeHashState(state);
    const decoded = decodeHashState(encoded);
    assert.equal(decoded.ok, true, decoded.reason ?? "");
    assert.deepEqual(decoded.state, {
      scenario: state.scenario,
      ttlMs: state.ttlMs,
      lane: state.lane,
      roomCode: state.roomCode.toUpperCase()
    });
    assert.equal(encodeHashState(decoded.state), encoded, "second encode differs");
  });
}

test("encodeHashState normalizes a lowercase room code to uppercase", () => {
  const hash = encodeHashState({
    scenario: "clean-interleave", ttlMs: 10000, lane: "", roomCode: PROTOCOL_ROOM.toLowerCase()
  });
  const decoded = decodeHashState(hash);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.state.roomCode, PROTOCOL_ROOM);
});

test("decodeHashState accepts the dash placeholder as an empty lane", () => {
  const decoded = decodeHashState(`#rr=1|clean-interleave|10000|-|${PROTOCOL_ROOM}`);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.state.lane, "");
});

const HOSTILE_HASHES = [
  "#rr=99|clean-interleave|10000|orchid|AAAAAA",
  "#rr=2|clean-interleave|10000|orchid|AAAAAA",
  "#rr=1|evil-scenario|10000|orchid|AAAAAA",
  "#rr=1|clean-interleave|NaN|orchid|AAAAAA",
  "#rr=1|clean-interleave|-5|orchid|AAAAAA",
  "#rr=1|clean-interleave|0|orchid|AAAAAA",
  "#rr=1|clean-interleave|999|orchid|AAAAAA",
  "#rr=1|clean-interleave|60001|orchid|AAAAAA",
  "#rr=1|clean-interleave|10.5|orchid|AAAAAA",
  "#rr=1|clean-interleave|10000|__proto__|AAAAAA",
  "#rr=1|clean-interleave|10000|constructor|AAAAAA",
  "#rr=1|clean-interleave|10000|GHOST|AAAAAA",
  "#rr=1|clean-interleave|10000|orchid|!!!!!!",
  "#rr=1|clean-interleave|10000|orchid|AAAAAB",
  "#rr=1|clean-interleave|10000|orchid|AAAAA",
  "#rr=1|clean-interleave|10000|orchid|AAAAAAA",
  "#rr=1|clean-interleave|10000|orchid",
  "#rr=",
  "#rr=1|clean-interleave|10000|orchid|AAAAAA|extra",
  "#rr=1|clean-interleave|10000|orchid|AAAAAA;drop",
  "javascript:alert(1)",
  "#other=1|clean-interleave|10000|orchid|AAAAAA"
];

for (const hash of HOSTILE_HASHES) {
  test(`decodeHashState fails closed on ${JSON.stringify(hash)}`, () => {
    const decoded = decodeHashState(hash);
    assert.equal(decoded.ok, false, "hostile bookmark was accepted");
    assert.ok(decoded.reason.length > 0);
  });
}

for (const hostile of [undefined, null, 42, {}, [], NaN, true]) {
  test(`decodeHashState fails closed on non string ${String(hostile)}`, () => {
    assert.equal(decodeHashState(hostile).ok, false);
  });
}

test("encodeHashState refuses state it cannot normalize", () => {
  assert.equal(encodeHashState(null), "");
  assert.equal(encodeHashState({}), "");
  assert.equal(encodeHashState({ scenario: "nope", ttlMs: 10000, lane: "", roomCode: PROTOCOL_ROOM }), "");
  assert.equal(encodeHashState({ scenario: "clean-interleave", ttlMs: -1, lane: "", roomCode: PROTOCOL_ROOM }), "");
  assert.equal(encodeHashState({ scenario: "clean-interleave", ttlMs: 10000, lane: "ghost", roomCode: PROTOCOL_ROOM }), "");
  assert.equal(encodeHashState({ scenario: "clean-interleave", ttlMs: 10000, lane: "", roomCode: "XXXXXX" }), "");
});

test("the codec never leaks inherited properties into a lane", () => {
  for (const lane of ["__proto__", "prototype", "constructor", "hasOwnProperty", "toString"]) {
    assert.equal(decodeHashState(`#rr=1|clean-interleave|10000|${lane}|${PROTOCOL_ROOM}`).ok, false);
  }
});

/* ----------------------------- self tests ------------------------------ */

test("runSelfTests ships at least fourteen checks", () => {
  const tests = runSelfTests();
  assert.ok(tests.length >= 14, `only ${tests.length} self tests shipped`);
});

test("every in-page self test passes", () => {
  const tests = runSelfTests();
  const failed = tests.filter((t) => !t.ok);
  assert.equal(failed.length, 0, failed.map((t) => `${t.id}: ${t.detail}`).join("; "));
});

test("self tests carry unique ids, names and details", () => {
  const tests = runSelfTests();
  const ids = new Set(tests.map((t) => t.id));
  assert.equal(ids.size, tests.length);
  for (const entry of tests) {
    assert.ok(entry.name.length > 5);
    assert.ok(entry.detail.length > 0);
    assert.equal(typeof entry.ok, "boolean");
  }
});

test("self tests are deterministic across runs", () => {
  assert.equal(
    JSON.stringify(runSelfTests()),
    JSON.stringify(runSelfTests())
  );
});

for (const id of ["sha-kat-abc", "checksum-typo", "ttl-boundary", "replay-isolation", "determinism", "csv-escape", "tamper-detect", "hash-roundtrip", "hash-failclosed", "model-completeness"]) {
  test(`self test ${id} is present and passing`, () => {
    const entry = runSelfTests().find((t) => t.id === id);
    assert.ok(entry, `missing self test ${id}`);
    assert.equal(entry.ok, true, entry.detail);
  });
}

/* --------------------------- page integration --------------------------- */

test("the protocol section exists in the page markup and starts hidden", () => {
  const html = PAGE.source;
  assert.match(html, /<section class="zone zone-protocol" id="protocol-zone"/);
  assert.match(html, /id="protocol-zone" aria-labelledby="protocol-title" hidden>/);
  for (const id of [
    "protocol-scenario", "protocol-ttl", "protocol-ttl-out", "protocol-lane",
    "btn-protocol-rerun", "protocol-summary", "protocol-table-body",
    "protocol-diagram-svg", "protocol-node-detail", "btn-exp-json", "btn-exp-csv",
    "btn-exp-md", "btn-exp-link", "btn-exp-tamper", "protocol-digest",
    "protocol-export-status", "protocol-export-out", "btn-selftest",
    "selftest-summary", "selftest-list"
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
});

test("app.js lazy-loads protocol-lab.js behind a failure guard", () => {
  const source = fs.readFileSync(path.join(repoRoot, "app.js"), "utf8");
  assert.match(source, /await import\("\.\/protocol-lab\.js"\)/);
  assert.match(source, /zone\.hidden = true/);
  assert.match(source, /zone\.hidden = false/);
});

test("live boot: the protocol zone unhides and renders all five rows", async () => {
  const env = await boot();
  const zone = env.getEl("protocol-zone");
  assert.equal(zone.hidden, false, "the lab must unhide once the module loads");
  const rows = env.getEl("protocol-table-body").children;
  assert.equal(rows.length, 5);
  for (const row of rows) assert.equal(row.children.length, 10);
});

test("live boot: summary line quotes all five scenarios and the ttl", async () => {
  const env = await boot();
  assert.match(env.getEl("protocol-summary").textContent, /5 scenarios at ttl 10\.0 s/);
  assert.match(env.getEl("protocol-summary").textContent, /checksum catch rate 100%/);
});

test("live boot: the digest line shows a full sha256 fingerprint", async () => {
  const env = await boot();
  assert.match(env.getEl("protocol-digest").textContent, /^sha256 [0-9a-f]{64}$/);
});

test("live boot: the space time svg renders nodes, lifelines and labels", async () => {
  const env = await boot();
  const svg = env.getEl("protocol-diagram-svg");
  assert.ok(svg.children.length > 10, "the diagram is empty");
  const nodes = svg.querySelectorAll("[data-seq]");
  const result = runFaultScenario("clean-interleave", { ttlMs: 10000 });
  assert.equal(nodes.length, result.events);
  assert.match(svg.getAttribute("viewBox") ?? "", /^0 0 720 330$/);
});

test("live boot: clicking an event node updates the trace detail", async () => {
  const env = await boot();
  const svg = env.getEl("protocol-diagram-svg");
  const node = svg.querySelectorAll("[data-seq]")[0];
  node.fire("click");
  assert.ok(env.getEl("protocol-node-detail").textContent.includes(`#${node.dataset.seq}`));
});

test("live boot: focusing an event node also updates the trace detail", async () => {
  const env = await boot();
  const svg = env.getEl("protocol-diagram-svg");
  const nodes = svg.querySelectorAll("[data-seq]");
  const target = nodes[nodes.length - 1];
  target.fire("focus");
  assert.ok(env.getEl("protocol-node-detail").textContent.includes(`#${target.dataset.seq}`));
});

test("live boot: switching the scenario select redraws the diagram", async () => {
  const env = await boot();
  const select = env.getEl("protocol-scenario");
  select.value = "spoofed-seq-rejection";
  select.fire("change");
  const svg = env.getEl("protocol-diagram-svg");
  const nodes = svg.querySelectorAll("[data-seq]");
  const expected = runFaultScenario("spoofed-seq-rejection", { ttlMs: 10000 });
  assert.equal(nodes.length, expected.events);
});

test("live boot: clicking a comparator row selects that scenario", async () => {
  const env = await boot();
  const rows = env.getEl("protocol-table-body").children;
  rows[1].fire("click");
  assert.equal(env.getEl("protocol-scenario").value, "stale-ttl-eviction");
  // The table re-rendered, so the active flag lives on the fresh row.
  assert.equal(env.getEl("protocol-table-body").children[1].dataset.active, "true");
  const svg = env.getEl("protocol-diagram-svg");
  const expected = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
  assert.equal(svg.querySelectorAll("[data-seq]").length, expected.events);
});

test("live boot: the ttl knob reruns the suite", async () => {
  const env = await boot();
  const ttl = env.getEl("protocol-ttl");
  ttl.value = "4000";
  ttl.fire("input");
  assert.match(env.getEl("protocol-summary").textContent, /ttl 4\.0 s/);
  assert.equal(env.getEl("protocol-ttl-out").textContent, "4.0 s");
});

test("live boot: highlighting a lane dims the other lanes", async () => {
  const env = await boot();
  const lane = env.getEl("protocol-lane");
  lane.value = "cobalt";
  lane.fire("change");
  const svg = env.getEl("protocol-diagram-svg");
  const dimmed = svg.querySelectorAll("[data-seq]").filter((g) => g.classList.contains("st-dim"));
  assert.ok(dimmed.length > 0, "no lanes were dimmed");
  assert.ok(dimmed.every((g) => g.dataset.lane !== "cobalt"));
});

test("live boot: JSON export fills the preview with the shared digest", async () => {
  const env = await boot();
  env.getEl("btn-exp-json").fire("click");
  const out = env.getEl("protocol-export-out").textContent;
  const digest = env.getEl("protocol-digest").textContent.replace("sha256 ", "");
  const parsed = JSON.parse(out);
  assert.equal(parsed.sha256, digest);
  assert.match(env.getEl("protocol-export-status").textContent, /JSON export ready/);
});

test("live boot: CSV and Markdown exports carry the same digest", async () => {
  const env = await boot();
  const digest = env.getEl("protocol-digest").textContent.replace("sha256 ", "");
  env.getEl("btn-exp-csv").fire("click");
  assert.ok(env.getEl("protocol-export-out").textContent.includes(`# sha256 ${digest}`));
  env.getEl("btn-exp-md").fire("click");
  assert.ok(env.getEl("protocol-export-out").textContent.includes(`sha256: ${digest}`));
});

test("live boot: the share link carries a strict bookmark hash", async () => {
  const env = await boot();
  env.getEl("btn-exp-link").fire("click");
  const out = env.getEl("protocol-export-out").textContent;
  const hash = out.slice(out.indexOf("#rr="));
  assert.equal(decodeHashState(hash).ok, true);
});

test("live boot: the verify and tamper demo detects the flip", async () => {
  const env = await boot();
  env.getEl("btn-exp-tamper").fire("click");
  const out = env.getEl("protocol-export-out").textContent;
  assert.match(out, /verify clean export: PASS/);
  assert.match(out, /verify tampered export: FAIL/);
  assert.match(env.getEl("protocol-export-status").textContent, /demo passed/);
});

test("live boot: the self test panel lists every check passing", async () => {
  const env = await boot();
  const items = env.getEl("selftest-list").children;
  assert.ok(items.length >= 14, `only ${items.length} self tests rendered`);
  for (const item of items) assert.equal(item.dataset.ok, "true", item.textContent);
  assert.match(env.getEl("selftest-summary").textContent, new RegExp(`^${items.length}/${items.length} passing$`));
});

test("live boot: rerunning the self tests through the button keeps them green", async () => {
  const env = await boot();
  env.getEl("btn-selftest").fire("click");
  assert.match(env.getEl("selftest-summary").textContent, /\/\d+ passing$/);
});

test("live boot: the rerun button keeps the comparator populated", async () => {
  const env = await boot();
  env.getEl("btn-protocol-rerun").fire("click");
  assert.equal(env.getEl("protocol-table-body").children.length, 5);
});

test("live boot: exported JSON verifies and a tampered copy does not", async () => {
  const env = await boot();
  env.getEl("btn-exp-json").fire("click");
  const exported = env.getEl("protocol-export-out").textContent;
  assert.equal(verifyAuditJSON(exported).ok, true);
  assert.equal(verifyAuditJSON(tamperAuditJSON(exported)).ok, false);
});

/* --------------------------- hostile probes ----------------------------- */

test("compareFaultScenarios tolerates hostile option shapes", () => {
  for (const opts of [{}, { ttlMs: NaN }, { ttlMs: -0 }, { ttlMs: Infinity }, { ttlMs: -50 }, { ttlMs: "10000" }, { roomCode: 42 }, { roomCode: null }]) {
    const results = compareFaultScenarios(opts);
    assert.equal(results.length, 5);
    assert.ok(results.every((r) => r.ok));
  }
});

test("an invalid room code makes every join honestly rejected", () => {
  const r = runFaultScenario("clean-interleave", { roomCode: "AAAAAB" });
  assert.equal(validateRoomCode("AAAAAB").valid, false, "AAAAAB must be invalid for this test");
  // The two advance steps still run the (empty) sweep; every client op refuses.
  assert.equal(r.accepted, 2);
  assert.equal(r.events, 0);
  assert.equal(r.monotonic, true, "an empty log is vacuously monotonic");
  assert.equal(r.rejected, 14, "all joins and traffic steps reject");
  const hist = Object.fromEntries(r.reasonHistogram.map((row) => [row.reason, row.count]));
  assert.equal(hist["invalid-room-code"], 4);
  assert.equal(hist["not-in-room"], 10);
});

test("buildAuditPayload survives hostile state fields", () => {
  const payload = buildAuditPayload({ state: null, results: "junk", selected: 42 });
  assert.equal(payload.room, "");
  assert.equal(payload.ttlMs, 0);
  assert.equal(payload.selected, "");
  assert.deepEqual(payload.scenarios, []);
  assert.equal(sha256Hex(canonicalJson(payload)).length, 64);
});

test("auditRecord still caches correctly after many keys", () => {
  const before = auditCacheSize();
  makeRecord("cache-grow-1");
  makeRecord("cache-grow-2");
  assert.ok(auditCacheSize() >= before + 2);
  assert.equal(makeRecord("cache-grow-1"), makeRecord("cache-grow-1"));
});

test("verifyAuditJSON refuses a digest valid document with the wrong format tag", () => {
  const record = makeRecord("format-tag");
  const parsed = JSON.parse(exportAuditJSON(record));
  parsed.format = "not-a-relayroom-audit";
  const v = verifyAuditJSON(JSON.stringify(parsed));
  assert.equal(v.ok, false, "a correct payload digest must not rescue the wrong export format");
  assert.match(v.reason, /format/);
});

test("verifyAuditJSON refuses a payload whose sha field is forged to match nothing", () => {
  const record = makeRecord("forged");
  const parsed = JSON.parse(exportAuditJSON(record));
  parsed.sha256 = "f".repeat(64);
  const v = verifyAuditJSON(JSON.stringify(parsed));
  assert.equal(v.ok, false);
  assert.equal(v.actual, record.digest);
});

test("canonicalJson of the five results has no banned shapes", () => {
  const text = canonicalJson(buildAuditPayload({
    state: { roomCode: PROTOCOL_ROOM, ttlMs: 10000, lane: "", scenario: "clean-interleave" },
    results: makeResults(),
    selected: "clean-interleave"
  }));
  assert.equal(text.includes("undefined"), false);
  assert.equal(text.includes("NaN"), false);
  assert.equal(text.includes("Infinity"), false);
});

test("deep frozen engine events survive the whole lab pipeline", () => {
  const r = runFaultScenario("clean-interleave");
  for (const event of r.log) {
    assert.equal(Object.isFrozen(event), true);
  }
  const model = buildSpaceTimeModel(r);
  assert.equal(model.nodes.length, r.log.length);
  const payload = buildAuditPayload({ state: protoShape(r), results: [r], selected: r.id });
  assert.ok(payload.scenarios.length === 1);
});

function protoShape(result) {
  return { roomCode: result.roomCode, ttlMs: result.ttlMs, lane: "", scenario: result.id };
}

test("canonicalJson rejects cyclic and over-deep structures without hanging", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJson(cyclic), /cyclic/i);
  let deep = 0;
  for (let i = 0; i < 203; i += 1) deep = { a: deep };
  assert.throws(() => canonicalJson(deep), /depth limit|cyclic/i);
});

test("csvCell quotes carriage returns as structural characters", () => {
  assert.equal(csvCell("one\rtwo"), '"one\rtwo"');
});

test("decodeHashState rejects noncanonical ttl spellings", () => {
  for (const ttl of ["10000 ", "010000", "1e4", "+10000"]) {
    assert.equal(decodeHashState(`#rr=1|clean-interleave|${ttl}|-|${PROTOCOL_ROOM}`).ok, false, ttl);
  }
});
