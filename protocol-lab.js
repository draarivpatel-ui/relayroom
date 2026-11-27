// RelayRoom protocol lab.
//
// A deterministic fault injection bench for the room core. Five scripted
// scenarios run against the real RelayEngine and the analytics auditor, an
// event graph model feeds the space time diagram, a pure JS SHA-256 stamps
// every audited export, and a strict bookmark codec carries lab state in the
// URL hash. No timers, no DOM, no network: every function here is pure.

import {
  CODE_ALPHABET,
  HEARTBEAT_TTL_MS,
  LAB_CLIENTS,
  RelayEngine,
  charValue,
  createRng,
  generateRoomCode,
  runScript,
  validateRoomCode
} from "./engine.js";
import { auditLog } from "./analytics.js";

export const PROTOCOL_LANES = LAB_CLIENTS.map((client) => client.id);
export const PROTOCOL_ROOM = generateRoomCode(createRng(20261122));
export const HASH_PREFIX = "#rr=";
export const HASH_VERSION = "1";
export const TTL_MIN_MS = 1000;
export const TTL_MAX_MS = 60000;

/* ------------------------------ SHA-256 -------------------------------- */
//
// FIPS 180-4, pure JS over bytes. Strings are UTF-8 encoded first (paired
// surrogates become one four byte sequence; a lone surrogate is encoded as
// its own three byte code point so the digest is still total and
// deterministic, matching the room's fail closed posture).

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

export function utf8Bytes(text) {
  const str = String(text);
  const bytes = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
        bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    }
  }
  return bytes;
}

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

// Accepts a string or any byte iterable (Array, Uint8Array). Returns the
// lowercase hex digest. Non byte entries are masked into the byte lane.
export function sha256Hex(input) {
  const bytes = typeof input === "string" ? utf8Bytes(input) : Array.from(input ?? [], (b) => Number(b) & 255);
  const length = bytes.length;
  // 64 bit big endian bit length. The high word counts 512 MiB chunks, which
  // is exact for every input this lab can produce.
  const lenHi = Math.floor(length / 0x20000000);
  const lenLo = (length * 8) >>> 0;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(
    (lenHi >>> 24) & 255, (lenHi >>> 16) & 255, (lenHi >>> 8) & 255, lenHi & 255,
    (lenLo >>> 24) & 255, (lenLo >>> 16) & 255, (lenLo >>> 8) & 255, lenLo & 255
  );
  const hash = new Uint32Array(SHA256_H0);
  const w = new Uint32Array(64);
  for (let block = 0; block < bytes.length; block += 64) {
    for (let i = 0; i < 16; i += 1) {
      const o = block + i * 4;
      w[i] = ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = hash[0]; let b = hash[1]; let c = hash[2]; let d = hash[3];
    let e = hash[4]; let f = hash[5]; let g = hash[6]; let h = hash[7];
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  let out = "";
  for (const word of hash) out += word.toString(16).padStart(8, "0");
  return out;
}

/* ------------------------- canonical JSON ------------------------------ */
//
// Deterministic stringify: object keys sorted in code point order, no
// whitespace, non finite numbers become null, undefined and functions are
// dropped like JSON.stringify drops them. Two logically equal states always
// produce the same canonical string and therefore the same digest.

const CANONICAL_DEPTH_LIMIT = 200;

export function canonicalJson(value) {
  function write(item, stack, depth) {
    if (item === null || typeof item === "boolean" || typeof item === "string") {
      return JSON.stringify(item);
    }
    if (typeof item === "number") {
      return Number.isFinite(item) ? JSON.stringify(item) : "null";
    }
    if (Array.isArray(item) || typeof item === "object") {
      if (depth > CANONICAL_DEPTH_LIMIT) throw new TypeError("nested value exceeds the canonical depth limit");
      if (stack.includes(item)) throw new TypeError("cyclic value cannot be canonicalized");
      const next = stack.concat([item]);
      if (Array.isArray(item)) {
        return `[${item.map((entry) => write(entry === undefined ? null : entry, next, depth + 1)).join(",")}]`;
      }
      const parts = [];
      for (const key of Object.keys(item).sort()) {
        const child = item[key];
        if (child === undefined || typeof child === "function") continue;
        parts.push(`${JSON.stringify(key)}:${write(child, next, depth + 1)}`);
      }
      return `{${parts.join(",")}}`;
    }
    return "null";
  }
  return write(value, [], 0);
}

/* --------------------------- fault scenarios --------------------------- */

export const FAULT_SCENARIO_IDS = [
  "clean-interleave",
  "stale-ttl-eviction",
  "partition-rejoin-replay",
  "spoofed-seq-rejection",
  "code-typo-storm"
];

const FAULT_SET = new Set(FAULT_SCENARIO_IDS);

// Every scenario is a function of the ttl only, so identical inputs always
// produce identical scripts, logs and metrics.
const SCENARIO_DEFS = {
  "clean-interleave": {
    title: "Clean Interleave",
    blurb: "All four lanes join, exchange notes, acks and replies, and keep their heartbeats fresh. Zero rejections expected.",
    script: () => [
      { op: "join", client: "orchid" },
      { op: "join", client: "maple" },
      { op: "join", client: "juniper" },
      { op: "join", client: "cobalt" },
      { op: "send", client: "orchid", text: "Roll call, all lanes live." },
      { op: "send", client: "maple", text: "Copy that." },
      { op: "send", client: "orchid", kind: "ack", replyTo: 6, text: "Ack, seq 6." },
      { op: "send", client: "juniper", kind: "reply", replyTo: 5, text: "On seq 5: agreed." },
      { op: "advance", ms: 3000 },
      { op: "heartbeat", client: "orchid" },
      { op: "heartbeat", client: "maple" },
      { op: "heartbeat", client: "juniper" },
      { op: "heartbeat", client: "cobalt" },
      { op: "send", client: "cobalt", text: "Watch is online." },
      { op: "send", client: "maple", kind: "reply", replyTo: 13, text: "On seq 13: welcome." },
      { op: "advance", ms: 2000 }
    ],
    expectedEvicted: () => [],
    replayLane: null
  },
  "stale-ttl-eviction": {
    title: "Stale TTL Eviction",
    blurb: "Cobalt stops pinging three heartbeats behind the pack. The sweep evicts exactly the lane that went silent past the ttl.",
    script: ({ ttlMs }) => {
      const finalHop = Math.max(0, Math.floor(ttlMs) - 3000);
      return [
        { op: "join", client: "orchid" },
        { op: "join", client: "maple" },
        { op: "join", client: "juniper" },
        { op: "join", client: "cobalt" },
        { op: "advance", ms: 3000 },
        { op: "heartbeat", client: "orchid" },
        { op: "heartbeat", client: "maple" },
        { op: "heartbeat", client: "juniper" },
        { op: "heartbeat", client: "cobalt" },
        { op: "advance", ms: 3000 },
        { op: "heartbeat", client: "orchid" },
        { op: "heartbeat", client: "juniper" },
        { op: "heartbeat", client: "maple" },
        { op: "advance", ms: 3000 },
        { op: "heartbeat", client: "orchid" },
        { op: "heartbeat", client: "juniper" },
        { op: "heartbeat", client: "maple" },
        { op: "advance", ms: finalHop },
        { op: "heartbeat", client: "orchid" },
        { op: "heartbeat", client: "maple" },
        { op: "heartbeat", client: "juniper" },
        { op: "send", client: "orchid", text: "Cobalt went quiet." },
        { op: "send", client: "cobalt", text: "Still here?" },
        { op: "join", client: "cobalt" },
        { op: "send", client: "cobalt", text: "Back online." },
        { op: "replay", fromSeq: "eviction-seq" }
      ];
    },
    // The first sweep fires 3000 ms after every join, so a ttl under 3000 ms
    // evicts the whole room there. At or above it the pack survives every
    // sweep and cobalt, silent since its last ping at t=3000, is evicted
    // alone. A non finite ttl evicts nothing by construction.
    expectedEvicted: ({ ttlMs }) => {
      if (!Number.isFinite(ttlMs)) return [];
      if (ttlMs < 3000) return [...PROTOCOL_LANES];
      return ["cobalt"];
    },
    replayLane: "cobalt"
  },
  "partition-rejoin-replay": {
    title: "Partition Rejoin Replay",
    blurb: "Maple drops off mid run, the room keeps working, and Maple's rejoin replay must hand back exactly the missed window.",
    script: () => [
      { op: "join", client: "orchid" },
      { op: "join", client: "maple" },
      { op: "join", client: "juniper" },
      { op: "join", client: "cobalt" },
      { op: "send", client: "orchid", text: "Queue opens." },
      { op: "send", client: "maple", text: "Maple in." },
      { op: "heartbeat", client: "orchid" },
      { op: "heartbeat", client: "maple" },
      { op: "heartbeat", client: "juniper" },
      { op: "heartbeat", client: "cobalt" },
      { op: "advance", ms: 2000 },
      { op: "leave", client: "maple", reason: "partition" },
      { op: "send", client: "orchid", text: "Work item one." },
      { op: "send", client: "juniper", text: "Work item two." },
      { op: "send", client: "cobalt", text: "Watch ping." },
      { op: "heartbeat", client: "orchid" },
      { op: "heartbeat", client: "juniper" },
      { op: "heartbeat", client: "cobalt" },
      { op: "advance", ms: 1000 },
      { op: "send", client: "orchid", kind: "reply", replyTo: 13, text: "On seq 13: item one done." },
      { op: "join", client: "maple" },
      { op: "replay", fromSeq: "leave-seq:maple" },
      { op: "send", client: "maple", text: "Caught up." }
    ],
    expectedEvicted: () => [],
    replayLane: "maple"
  },
  "spoofed-seq-rejection": {
    title: "Spoofed Seq Rejection",
    blurb: "A hostile script throws duplicate joins, ghost sends, forged reply targets, unknown ops and empty text at the room. Every spoof must be refused.",
    script: () => [
      { op: "join", client: "orchid" },
      { op: "join", client: "maple" },
      { op: "join", client: "juniper" },
      { op: "join", client: "cobalt" },
      { op: "join", client: "orchid" },
      { op: "send", client: "ghost", text: "spoofed note" },
      { op: "send", client: "orchid", text: "" },
      { op: "send", client: "orchid", text: "ref future", replyTo: 9999 },
      { op: "send", client: "orchid", text: "ref join", replyTo: 1 },
      { op: "send", client: "orchid", kind: "worm", text: "bad kind" },
      { op: "heartbeat", client: "ghost" },
      { op: "leave", client: "ghost" },
      { op: "teleport", client: "orchid" },
      null,
      { op: "send", client: "orchid", text: "Legit note after the storm." },
      { op: "heartbeat", client: "maple" },
      { op: "advance", ms: 500 },
      { op: "send", client: "maple", text: "Still healthy." }
    ],
    expectedEvicted: () => [],
    replayLane: null
  },
  "code-typo-storm": {
    title: "Code Typo Storm",
    blurb: "A seeded storm mutates every position of 120 valid room codes. All 720 typos must fail validation, and joins against the mutated rooms must all be refused.",
    script: () => [
      { op: "join", client: "orchid" },
      { op: "join", client: "maple" },
      { op: "send", client: "orchid", text: "Storm baseline." },
      { op: "advance", ms: 1500 },
      { op: "heartbeat", client: "maple" },
      { op: "send", client: "maple", kind: "ack", replyTo: 3, text: "Ack, seq 3." }
    ],
    expectedEvicted: () => [],
    replayLane: null,
    stormSeed: 99173,
    stormCodes: 120,
    stormJoins: 24
  }
};

export function listFaultScenarios() {
  return FAULT_SCENARIO_IDS.map((id) => ({ id, title: SCENARIO_DEFS[id].title, blurb: SCENARIO_DEFS[id].blurb }));
}

const REASON_RULES = [
  [/room code is not valid/i, "invalid-room-code"],
  [/already in the room/i, "duplicate-join"],
  [/not in the room/i, "not-in-room"],
  [/client id is required/i, "missing-client-id"],
  [/at most .* characters/i, "field-too-long"],
  [/replyTo must be/i, "bad-reply-target"],
  [/Unknown op/i, "unknown-op"],
  [/Malformed step/i, "malformed-step"],
  [/Unknown message kind/i, "unknown-kind"],
  [/text is required/i, "missing-text"]
];

export function reasonCategory(reason) {
  const text = typeof reason === "string" ? reason : "";
  for (const [pattern, category] of REASON_RULES) {
    if (pattern.test(text)) return category;
  }
  return "other";
}

// The replay and eviction steps quote a real sequence number: the eviction
// step replays from the stale leave it just produced, the partition step
// replays from the moment the lane dropped. A probe run resolves each marker
// against its own deterministic log; the real run then replays the identical
// resolved script. The referenced leave always precedes the replay step in
// the shipped scripts, so the final probe log names the same event.
function resolveFromSeq(marker, log) {
  if (marker === "eviction-seq") {
    const leave = [...log].reverse().find((e) => e.type === "leave" && e.reason === "stale");
    return leave ? leave.seq : 0;
  }
  if (typeof marker === "string" && marker.startsWith("leave-seq:")) {
    const who = marker.slice("leave-seq:".length);
    const leave = [...log].reverse().find((e) => e.type === "leave" && e.clientId === who);
    return leave ? leave.seq : 0;
  }
  const n = Number(marker);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function checksumStorm(def) {
  const rng = createRng(def.stormSeed ?? 99173);
  const count = Number.isInteger(def.stormCodes) && def.stormCodes > 0 ? Math.min(def.stormCodes, 400) : 120;
  const codes = [];
  let mutations = 0;
  let rejected = 0;
  const mutatedCodes = [];
  for (let i = 0; i < count; i += 1) {
    const code = generateRoomCode(rng);
    codes.push(code);
    for (let position = 0; position < code.length; position += 1) {
      const next = CODE_ALPHABET[(charValue(code[position]) + 1) % CODE_ALPHABET.length];
      const mutated = code.slice(0, position) + next + code.slice(position + 1);
      mutations += 1;
      if (!validateRoomCode(mutated).valid) rejected += 1;
      else if (mutatedCodes.length < 8) mutatedCodes.push(mutated);
    }
  }
  // A join storm: the first mutated codes drive real engines, and every join
  // must be refused because the mutated room code is invalid. Any that slip
  // through land in joinsAccepted, which keeps the report honest.
  let joinsRejected = 0;
  let joinsAccepted = 0;
  const joinAttempts = Math.min(def.stormJoins ?? 24, count * 6);
  const joinRng = createRng((def.stormSeed ?? 99173) ^ 0x51ab);
  const pool = [];
  for (const code of codes) {
    for (let position = 0; position < code.length; position += 1) {
      const next = CODE_ALPHABET[(charValue(code[position]) + 1) % CODE_ALPHABET.length];
      pool.push(code.slice(0, position) + next + code.slice(position + 1));
    }
  }
  for (let i = 0; i < joinAttempts; i += 1) {
    const pickIndex = Math.floor(joinRng() * pool.length) % pool.length;
    const mutated = pool[pickIndex];
    const engine = new RelayEngine({ roomCode: mutated });
    if (engine.join("orchid").ok) joinsAccepted += 1;
    else joinsRejected += 1;
  }
  return {
    codes: count,
    uniqueCodes: new Set(codes).size,
    mutations,
    rejected,
    caught: rejected === mutations,
    catchRate: mutations ? rejected / mutations : 0,
    leakedMutations: mutatedCodes,
    joinAttempts,
    joinsRejected,
    joinsAccepted
  };
}

export function runFaultScenario(id, options = {}) {
  if (!FAULT_SET.has(id)) {
    return { ok: false, id: typeof id === "string" ? id : "", reason: `Unknown scenario ${String(id)}.` };
  }
  const def = SCENARIO_DEFS[id];
  const ttlMs = Number.isFinite(Number(options.ttlMs)) ? Number(options.ttlMs) : HEARTBEAT_TTL_MS;
  const roomCode = typeof options.roomCode === "string" ? options.roomCode : PROTOCOL_ROOM;
  const script = def.script({ ttlMs });
  // A probe run over the raw script resolves every replay marker to the
  // concrete sequence it refers to; the reported run then executes the
  // identical resolved script, so what the trace shows is what ran.
  const probe = new RelayEngine({ roomCode, heartbeatTtlMs: ttlMs });
  runScript(probe, script);
  let lastReplayFromSeq = null;
  const resolved = script.map((step) => {
    if (step && step.op === "replay") {
      const fromSeq = typeof step.fromSeq === "string"
        ? resolveFromSeq(step.fromSeq, probe.log)
        : resolveFromSeq(step.fromSeq ?? 0, probe.log);
      lastReplayFromSeq = fromSeq;
      return { ...step, fromSeq };
    }
    return step;
  });
  const engine = new RelayEngine({ roomCode, heartbeatTtlMs: ttlMs });
  const { trace, replay } = runScript(engine, resolved);

  const accepted = trace.filter((entry) => entry.ok).length;
  const rejected = trace.length - accepted;
  const histogram = new Map();
  for (const entry of trace) {
    if (entry.ok) continue;
    const category = reasonCategory(entry.reason);
    histogram.set(category, (histogram.get(category) ?? 0) + 1);
  }
  const reasonHistogram = [...histogram.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1));

  const audit = auditLog(engine.log, { strictMembership: true });
  const evicted = engine.log
    .filter((e) => e.type === "leave" && e.reason === "stale")
    .map((e) => e.clientId);
  const expectedEvicted = def.expectedEvicted({ ttlMs });
  const evictedSet = new Set(evicted);
  const expectedSet = new Set(expectedEvicted);
  const falsePositives = evicted.filter((who) => !expectedSet.has(who));
  const misses = expectedEvicted.filter((who) => !evictedSet.has(who));
  const staleLeaves = engine.log.filter((e) => e.type === "leave" && e.reason === "stale");
  const overTtl = staleLeaves.filter((e) => Number.isFinite(e.silentForMs) && e.silentForMs > ttlMs).length;
  const evictions = {
    count: evicted.length,
    ids: evicted,
    expected: expectedEvicted,
    falsePositives,
    misses,
    precision: evicted.length ? (evicted.length - falsePositives.length) / evicted.length : (expectedEvicted.length ? 0 : 1),
    overTtlCount: overTtl,
    withinTtlCount: staleLeaves.length - overTtl
  };

  const replaySeqs = replay.map((e) => e.seq);
  const replayConsecutive = replaySeqs.every((seq, i) => i === 0 || seq === replaySeqs[i - 1] + 1);
  // The expected window is measured at the moment the last replay step ran:
  // accepted events produced by later steps had not been appended yet, so
  // they do not count toward what the replay owed the rejoining client.
  const lastReplayIndex = trace.reduce((idx, entry, i) => (entry.op === "replay" ? i : idx), -1);
  const eventsAfterReplay = lastReplayIndex < 0 ? 0
    : trace.slice(lastReplayIndex + 1).filter((entry) => entry.ok && Number.isInteger(entry.seq)).length;
  const atReplaySeq = engine.log.length - eventsAfterReplay;
  const expectedEvents = lastReplayFromSeq !== null
    ? engine.log.filter((e) => e.seq > lastReplayFromSeq && e.seq <= atReplaySeq)
    : [];
  const replayInfo = {
    requestedFromSeq: lastReplayFromSeq,
    returned: replay.length,
    first: replaySeqs.length ? replaySeqs[0] : null,
    last: replaySeqs.length ? replaySeqs[replaySeqs.length - 1] : null,
    consecutive: replayConsecutive,
    detached: replay.every((e) => !engine.log.includes(e)),
    expectedCount: expectedEvents.length,
    seqs: replaySeqs
  };
  replayInfo.complete = lastReplayFromSeq !== null
    && replay.length === expectedEvents.length
    && replayConsecutive
    && replay.every((e, i) => e.seq === expectedEvents[i].seq);

  const monotonic = engine.log.every((e, i) => i === 0 || e.seq === engine.log[i - 1].seq + 1)
    && (engine.log.length === 0 || engine.log[0].seq === 1);

  const checksum = id === "code-typo-storm" ? checksumStorm(def) : null;

  return {
    ok: true,
    id,
    title: def.title,
    blurb: def.blurb,
    roomCode,
    ttlMs,
    steps: trace.length,
    accepted,
    rejected,
    reasonHistogram,
    events: engine.log.length,
    lastSeq: engine.log.length ? engine.log[engine.log.length - 1].seq : 0,
    monotonic,
    auditViolations: audit.violationCount,
    auditValid: audit.valid,
    evictions,
    replay: replayInfo,
    replayLane: def.replayLane,
    checksum,
    log: engine.log,
    trace
  };
}

export function compareFaultScenarios(options = {}) {
  return FAULT_SCENARIO_IDS.map((id) => runFaultScenario(id, options));
}

/* ------------------------ space time model ----------------------------- */

function fmtClock(ms) {
  const t = Number.isFinite(ms) ? ms : 0;
  const minutes = Math.floor(t / 60000);
  const seconds = Math.floor((t % 60000) / 1000);
  const tenths = Math.floor((t % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

function nodeLabel(event) {
  const seq = `#${event.seq}`;
  const at = fmtClock(event.time);
  const who = event.clientId ?? "room";
  if (event.type === "send") {
    const ref = event.replyTo ? `, reply to #${event.replyTo}` : "";
    return `${seq} ${at} ${who} ${event.kind}${ref}: ${event.text}`;
  }
  if (event.type === "join") return `${seq} ${at} ${who} joins (${event.device ?? "device"})`;
  if (event.type === "leave") {
    const silent = event.reason === "stale" && Number.isFinite(event.silentForMs)
      ? ` after ${Math.round(event.silentForMs)} ms silent` : "";
    return `${seq} ${at} ${who} leaves, ${event.reason}${silent}`;
  }
  return `${seq} ${at} ${who} ping`;
}

// Build the diagram model from a scenario result's log: one node per event,
// arrows for sends and replies, pings for heartbeats, cutoffs for stale
// evictions, and spans for silent windows and replay windows.
export function buildSpaceTimeModel(result, options = {}) {
  const log = Array.isArray(result?.log) ? result.log : [];
  const lanes = [...PROTOCOL_LANES];
  const laneIndex = new Map(lanes.map((lane, i) => [lane, i]));
  const nodes = [];
  const arrows = [];
  const pings = [];
  const joins = [];
  const cutoffs = [];
  const spans = [];
  const seqToLane = new Map();

  for (const event of log) {
    if (event === null || typeof event !== "object") continue;
    const lane = laneIndex.has(event.clientId) ? event.clientId : null;
    const laneIdx = lane ? laneIndex.get(lane) : -1;
    nodes.push({
      seq: event.seq,
      time: event.time,
      lane,
      laneIndex: laneIdx,
      type: event.type,
      kind: event.kind ?? null,
      label: nodeLabel(event)
    });
    if (event.type === "send") seqToLane.set(event.seq, lane);
    if (event.type === "join") joins.push({ seq: event.seq, time: event.time, lane, laneIndex: laneIdx });
    if (event.type === "heartbeat") {
      pings.push({ seq: event.seq, time: event.time, lane, laneIndex: laneIdx });
    }
    if (event.type === "send") {
      const members = Array.isArray(event.members) ? event.members : [];
      if ((event.kind === "reply" || event.kind === "ack") && seqToLane.has(event.replyTo)) {
        const target = seqToLane.get(event.replyTo);
        arrows.push({
          seq: event.seq,
          time: event.time,
          from: lane,
          to: target,
          fromIndex: laneIdx,
          toIndex: laneIndex.get(target),
          kind: event.kind,
          label: nodeLabel(event)
        });
      } else {
        for (const member of members) {
          if (member === event.clientId || !laneIndex.has(member)) continue;
          arrows.push({
            seq: event.seq,
            time: event.time,
            from: lane,
            to: member,
            fromIndex: laneIdx,
            toIndex: laneIndex.get(member),
            kind: event.kind ?? "note",
            label: nodeLabel(event)
          });
        }
      }
    }
    if (event.type === "leave" && event.reason === "stale") {
      cutoffs.push({
        seq: event.seq,
        time: event.time,
        lane,
        laneIndex: laneIdx,
        silentForMs: Number.isFinite(event.silentForMs) ? event.silentForMs : null,
        label: nodeLabel(event)
      });
      if (Number.isFinite(event.silentForMs) && event.silentForMs > 0) {
        spans.push({
          kind: "silent",
          lane,
          laneIndex: laneIdx,
          fromTime: Math.max(0, event.time - event.silentForMs),
          toTime: event.time,
          label: `${event.clientId} silent for ${Math.round(event.silentForMs)} ms`
        });
      }
    }
  }

  const replay = result?.replay;
  if (replay && replay.returned > 0 && Number.isInteger(replay.first) && Number.isInteger(replay.last)) {
    const firstEvent = log.find((e) => e && e.seq === replay.first);
    const lastEvent = log.find((e) => e && e.seq === replay.last);
    if (firstEvent && lastEvent) {
      const lane = result.replayLane && laneIndex.has(result.replayLane) ? result.replayLane : null;
      spans.push({
        kind: "replay",
        lane,
        laneIndex: lane ? laneIndex.get(lane) : -1,
        fromSeq: replay.first,
        toSeq: replay.last,
        fromTime: firstEvent.time,
        toTime: lastEvent.time,
        count: replay.returned,
        label: `replay window: ${replay.returned} events, seq ${replay.first} to ${replay.last}`
      });
    }
  }

  const maxTime = nodes.reduce((m, e) => Math.max(m, Number.isFinite(e.time) ? e.time : 0), 0);
  const tickCount = Math.min(7, Math.max(2, Math.floor(maxTime / 4000) + 1));
  const ticks = [];
  for (let i = 0; i < tickCount; i += 1) {
    const t = maxTime === 0 ? 0 : Math.round((maxTime * i) / (tickCount - 1));
    ticks.push({ time: t, label: fmtClock(t) });
  }
  if (maxTime > 0 && ticks[ticks.length - 1].time !== maxTime) {
    ticks.push({ time: maxTime, label: fmtClock(maxTime) });
  }

  return {
    lanes,
    nodes,
    arrows,
    pings,
    joins,
    cutoffs,
    spans,
    ticks,
    maxTime,
    eventCount: nodes.length,
    scenario: result?.id ?? null,
    highlightLane: options.highlightLane ?? null
  };
}

/* ------------------------- audited exporter ---------------------------- */

// One canonical, digest-stamped record per state key. The on-page
// fingerprint, the JSON export, the CSV provenance header and the Markdown
// footer all quote the same record, so they always carry the same digest.
const auditCache = new Map();

export function auditRecord(stateKey, buildPayload) {
  const key = String(stateKey);
  if (auditCache.has(key)) return auditCache.get(key);
  const payload = buildPayload();
  const canonical = canonicalJson(payload);
  const record = Object.freeze({
    key,
    canonical,
    payload,
    digest: sha256Hex(canonical)
  });
  auditCache.set(key, record);
  return record;
}

export function auditCacheSize() {
  return auditCache.size;
}

// The state key covers everything that changes the exported numbers, so a
// cached digest can never describe a different run.
export function protocolStateKey(state) {
  return canonicalJson({
    room: typeof state?.roomCode === "string" ? state.roomCode : "",
    scenario: typeof state?.scenario === "string" ? state.scenario : "",
    lane: typeof state?.lane === "string" ? state.lane : "",
    ttl: Number.isFinite(state?.ttlMs) ? state.ttlMs : 0
  });
}

export function scenarioExportRows(result) {
  const summary = result ?? {};
  const evictions = summary.evictions ?? {};
  const replay = summary.replay ?? {};
  const checksum = summary.checksum ?? {};
  return {
    scenario: summary.id ?? "",
    title: summary.title ?? "",
    steps: summary.steps ?? 0,
    accepted: summary.accepted ?? 0,
    rejected: summary.rejected ?? 0,
    topReason: summary.reasonHistogram?.length ? `${summary.reasonHistogram[0].reason} x${summary.reasonHistogram[0].count}` : "none",
    evictions: evictions.count ?? 0,
    evictionPrecision: evictions.precision ?? 0,
    replayReturned: replay.returned ?? 0,
    replayComplete: replay.complete === true,
    monotonic: summary.monotonic === true,
    auditViolations: summary.auditViolations ?? 0,
    catchRate: checksum.catchRate ?? null,
    events: summary.events ?? 0
  };
}

export function buildAuditPayload({ state, results, selected }) {
  const list = Array.isArray(results) ? results : [];
  return {
    format: "relayroom-protocol-audit",
    version: 1,
    room: typeof state?.roomCode === "string" ? state.roomCode : "",
    ttlMs: Number.isFinite(state?.ttlMs) ? state.ttlMs : 0,
    highlightedLane: typeof state?.lane === "string" ? state.lane : "",
    selected: typeof selected === "string" ? selected : "",
    scenarios: list.map((r) => scenarioExportRows(r)),
    deterministic: true,
    transport: "local-simulation"
  };
}

export function exportAuditJSON(record) {
  return `${JSON.stringify({ format: "relayroom-audit", sha256: record.digest, payload: record.payload }, null, 2)}\n`;
}

export function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let text = String(value);
  // Formula safety: trigger characters hidden after whitespace, control
  // characters, or Unicode format characters still get a quote prefix.
  const lead = (text.match(/^[\s\p{Cc}\p{Cf}\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]*/u) || [""])[0];
  const rest = text.slice(lead.length);
  if (lead.length > 0 || /^[=+\-@]/.test(rest)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

const CSV_HEADERS = [
  "scenario", "title", "steps", "accepted", "rejected", "top_reason",
  "evictions", "eviction_precision", "replay_returned", "replay_complete",
  "monotonic", "audit_violations", "catch_rate", "events"
];

export function exportAuditCSV(record) {
  const rows = record.payload.scenarios ?? [];
  const lines = [
    `# relayroom protocol audit`,
    `# sha256 ${record.digest}`,
    `# room ${csvCell(record.payload.room)} ttl ${record.payload.ttlMs} selected ${csvCell(record.payload.selected)}`,
    CSV_HEADERS.map(csvCell).join(",")
  ];
  for (const row of rows) {
    lines.push([
      row.scenario, row.title, row.steps, row.accepted, row.rejected, row.topReason,
      row.evictions, row.evictionPrecision, row.replayReturned, row.replayComplete,
      row.monotonic, row.auditViolations, row.catchRate ?? "", row.events
    ].map(csvCell).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function exportAuditMarkdown(record) {
  const rows = record.payload.scenarios ?? [];
  const lines = [
    "## RelayRoom Protocol Audit",
    "",
    `Room ${record.payload.room}, ttl ${record.payload.ttlMs} ms, selected ${record.payload.selected || "none"}.`,
    "",
    "| Scenario | Steps | Accepted | Rejected | Evictions | Precision | Replay | Complete | Monotonic | Violations | Catch rate |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"
  ];
  for (const row of rows) {
    const catchRate = row.catchRate === null || row.catchRate === undefined ? "" : String(row.catchRate);
    lines.push(`| ${row.title} | ${row.steps} | ${row.accepted} | ${row.rejected} | ${row.evictions} | ${row.evictionPrecision} | ${row.replayReturned} | ${row.replayComplete} | ${row.monotonic} | ${row.auditViolations} | ${catchRate} |`);
  }
  lines.push("", `sha256: ${record.digest}`, "");
  return lines.join("\n");
}

export function verifyAuditJSON(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: "export does not parse as JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || parsed.payload === undefined) {
    return { ok: false, reason: "export has no payload" };
  }
  if (parsed.format !== "relayroom-audit") {
    return { ok: false, reason: "export format is not relayroom-audit" };
  }
  let actual;
  try {
    actual = sha256Hex(canonicalJson(parsed.payload));
  } catch {
    return { ok: false, reason: "payload cannot be canonicalized safely" };
  }
  const expected = typeof parsed.sha256 === "string" ? parsed.sha256 : "";
  return {
    ok: actual === expected && expected.length === 64,
    expected,
    actual,
    reason: actual === expected ? "digest matches" : "digest mismatch"
  };
}

// Flip exactly one metric in an exported document so the verify step can
// demonstrate a detected mismatch. Returns the tampered document text.
export function tamperAuditJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  const rows = parsed?.payload?.scenarios;
  if (Array.isArray(rows) && rows.length) {
    const row = rows[0];
    row.accepted = (Number.isFinite(row.accepted) ? row.accepted : 0) + 1;
  }
  return JSON.stringify(parsed, null, 2);
}

/* --------------------------- hash codec -------------------------------- */

function normalizeHashState(state) {
  if (state === null || typeof state !== "object" || Array.isArray(state)) return null;
  const scenario = FAULT_SET.has(state.scenario) ? state.scenario : null;
  const ttl = Number(state.ttlMs);
  const ttlMs = Number.isInteger(ttl) && ttl >= TTL_MIN_MS && ttl <= TTL_MAX_MS ? ttl : null;
  const rawLane = state.lane;
  const lane = rawLane === "" || rawLane === null || rawLane === undefined
    ? ""
    : (typeof rawLane === "string" && PROTOCOL_LANES.includes(rawLane) ? rawLane : null);
  const check = typeof state.roomCode === "string" ? validateRoomCode(state.roomCode) : { valid: false };
  const roomCode = check.valid ? check.code : null;
  if (scenario === null || ttlMs === null || lane === null || roomCode === null) return null;
  return { scenario, ttlMs, lane, roomCode };
}

export function encodeHashState(state) {
  const normalized = normalizeHashState(state);
  if (!normalized) return "";
  const lane = normalized.lane === "" ? "-" : normalized.lane;
  return `${HASH_PREFIX}${HASH_VERSION}|${normalized.scenario}|${normalized.ttlMs}|${lane}|${normalized.roomCode}`;
}

export function decodeHashState(hash) {
  if (typeof hash !== "string") return { ok: false, reason: "bookmark must be a string" };
  if (!hash.startsWith(HASH_PREFIX)) return { ok: false, reason: "missing #rr= prefix" };
  const parts = hash.slice(HASH_PREFIX.length).split("|");
  if (parts.length !== 5) return { ok: false, reason: "expected five fields" };
  const [version, scenario, ttlRaw, laneRaw, roomRaw] = parts;
  if (version !== HASH_VERSION) return { ok: false, reason: `unsupported version ${version}` };
  if (roomRaw.length !== 6) return { ok: false, reason: "room code must be six characters" };
  if (!/^(?:[1-9]\d{3}|[1-5]\d{4}|60000)$/.test(ttlRaw)) return { ok: false, reason: "ttl must be canonical decimal milliseconds" };
  const state = normalizeHashState({
    scenario,
    ttlMs: Number(ttlRaw),
    lane: laneRaw === "-" ? "" : laneRaw,
    roomCode: roomRaw
  });
  if (!state) return { ok: false, reason: "one or more fields failed validation" };
  return { ok: true, state };
}

/* ----------------------------- self tests ------------------------------ */

function freshLabEngine() {
  return new RelayEngine({ roomCode: PROTOCOL_ROOM });
}

export function runSelfTests() {
  const tests = [];
  const check = (id, name, fn) => {
    try {
      const detail = fn();
      tests.push({ id, name, ok: true, detail: detail ?? "pass" });
    } catch (error) {
      tests.push({ id, name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };
  const expect = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  check("sha-kat-abc", "SHA-256 known answer, three byte message", () => {
    expect(
      sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "abc digest mismatch"
    );
    return "ba7816bf...f20015ad";
  });

  check("sha-kat-empty", "SHA-256 known answer, empty message", () => {
    expect(
      sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "empty digest mismatch"
    );
    return "e3b0c442...7852b855";
  });

  check("sha-kat-56", "SHA-256 known answer, 448 bit message", () => {
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ===
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
      "448 bit digest mismatch"
    );
    return "248d6a61...419db06c1";
  });

  check("sha-utf8", "SHA-256 UTF-8 encoding is deterministic and input sensitive", () => {
    const a = sha256Hex("relay room 31");
    expect(a === sha256Hex("relay room 31"), "same input, different digest");
    expect(a !== sha256Hex("relay room 32"), "different input, same digest");
    expect(/^[0-9a-f]{64}$/.test(a), "digest is not 64 lowercase hex chars");
    return "stable and sensitive";
  });

  check("checksum-typo", "31 char checksum rejects every single typo of a valid code", () => {
    const code = generateRoomCode(createRng(424242));
    expect(validateRoomCode(code).valid, "seeded code must be valid");
    let rejected = 0;
    for (let position = 0; position < 6; position += 1) {
      const mutated = code.slice(0, position) +
        CODE_ALPHABET[(charValue(code[position]) + 1) % CODE_ALPHABET.length] +
        code.slice(position + 1);
      if (!validateRoomCode(mutated).valid) rejected += 1;
    }
    expect(rejected === 6, `only ${rejected} of 6 typos rejected`);
    return "6 of 6 typos rejected";
  });

  check("seq-monotonic", "Global sequence numbers stay strictly increasing", () => {
    const result = runFaultScenario("clean-interleave", { ttlMs: 10000 });
    expect(result.ok, "scenario run failed");
    expect(result.monotonic, "log sequence is not strictly +1");
    expect(result.auditViolations === 0, `${result.auditViolations} audit violations`);
    return `${result.events} events, strict +1 order`;
  });

  check("ttl-boundary", "TTL boundary: silence at the ttl survives, past it evicts", () => {
    const atEdge = freshLabEngine();
    atEdge.join("orchid");
    expect(atEdge.tick(10000).length === 0, "silence of exactly the ttl must not evict");
    const pastEdge = freshLabEngine();
    pastEdge.join("orchid");
    expect(pastEdge.tick(10001).length === 1, "one ms past the ttl must evict");
    return "10000 ms survives, 10001 ms evicts";
  });

  check("replay-isolation", "Replay hands out copies isolated from the log", () => {
    const engine = freshLabEngine();
    engine.join("orchid");
    engine.send("orchid", "note");
    const backlog = engine.replay(0);
    expect(Object.isFrozen(engine.log[1].members), "log members not frozen");
    let threw = false;
    try { backlog[1].members.push("intruder"); } catch { threw = true; }
    expect(threw, "replayed members accepted a mutation");
    return "replayed members stay frozen";
  });

  check("replay-window", "Replay returns exactly the events after fromSeq", () => {
    const result = runFaultScenario("partition-rejoin-replay", { ttlMs: 10000 });
    expect(result.replay.returned === result.replay.expectedCount, "replay count mismatch");
    expect(result.replay.complete === true, "replay window incomplete");
    return `${result.replay.returned} events in the window`;
  });

  check("determinism", "Identical runs produce identical metrics", () => {
    const a = runFaultScenario("stale-ttl-eviction", { ttlMs: 9000 });
    const b = runFaultScenario("stale-ttl-eviction", { ttlMs: 9000 });
    const strip = ({ log, trace, ...rest }) => rest;
    expect(canonicalJson(strip(a)) === canonicalJson(strip(b)), "two runs diverged");
    return "metrics identical across runs";
  });

  check("csv-escape", "CSV cells escape formula triggers and structural characters", () => {
    expect(csvCell("=CMD()") === "'=CMD()", "formula cell not prefixed");
    expect(csvCell('+1') === "'+1", "plus cell not prefixed");
    expect(csvCell('a,b') === '"a,b"', "comma cell not quoted");
    expect(csvCell('say "hi"') === '"say ""hi"""', "quote cell not doubled");
    return "formula triggers neutralized";
  });

  check("tamper-detect", "Tamper detection: one changed field breaks the digest", () => {
    const record = auditRecord("selftest-tamper", () => buildAuditPayload({
      state: { roomCode: PROTOCOL_ROOM, ttlMs: 10000, lane: "", scenario: "clean-interleave" },
      results: [runFaultScenario("clean-interleave", { ttlMs: 10000 })],
      selected: "clean-interleave"
    }));
    const good = exportAuditJSON(record);
    expect(verifyAuditJSON(good).ok, "clean export failed verification");
    const bad = tamperAuditJSON(good);
    expect(!verifyAuditJSON(bad).ok, "tampered export still verifies");
    return "flip detected";
  });

  check("digest-parity", "One digest stamps JSON, CSV and Markdown identically", () => {
    const record = auditRecord("selftest-parity", () => buildAuditPayload({
      state: { roomCode: PROTOCOL_ROOM, ttlMs: 10000, lane: "", scenario: "clean-interleave" },
      results: [runFaultScenario("clean-interleave", { ttlMs: 10000 })],
      selected: "clean-interleave"
    }));
    expect(exportAuditJSON(record).includes(record.digest), "JSON missing digest");
    expect(exportAuditCSV(record).includes(`# sha256 ${record.digest}`), "CSV header missing digest");
    expect(exportAuditMarkdown(record).includes(`sha256: ${record.digest}`), "Markdown footer missing digest");
    return `${record.digest.slice(0, 12)}... shared`;
  });

  check("hash-roundtrip", "#rr= bookmark round trips every field", () => {
    const state = { scenario: "stale-ttl-eviction", ttlMs: 12000, lane: "cobalt", roomCode: PROTOCOL_ROOM };
    const encoded = encodeHashState(state);
    expect(encoded.startsWith(HASH_PREFIX), "encoded bookmark lost its prefix");
    const decoded = decodeHashState(encoded);
    expect(decoded.ok === true, `decode failed: ${decoded.reason ?? ""}`);
    expect(decoded.state.scenario === "stale-ttl-eviction", "scenario lost");
    expect(decoded.state.ttlMs === 12000, "ttl lost");
    expect(decoded.state.lane === "cobalt", "lane lost");
    expect(decoded.state.roomCode === PROTOCOL_ROOM, "room code lost");
    expect(encodeHashState(decoded.state) === encoded, "second encode differs");
    return "encode, decode, encode identical";
  });

  check("hash-failclosed", "#rr= bookmark fails closed on hostile input", () => {
    const hostile = [
      "#rr=99|clean-interleave|10000|orchid|AAAAAA",
      "#rr=1|evil|10000|orchid|AAAAAA",
      "#rr=1|clean-interleave|NaN|orchid|AAAAAA",
      "#rr=1|clean-interleave|10000|__proto__|AAAAAA",
      "#rr=1|clean-interleave|10000|orchid|!!!!!!",
      "#rr=",
      "#rr=1|clean-interleave",
      "javascript:alert(1)"
    ];
    for (const hash of hostile) {
      expect(decodeHashState(hash).ok === false, `hostile bookmark accepted: ${hash}`);
    }
    return `${hostile.length} hostile bookmarks refused`;
  });

  check("model-completeness", "Space time model covers every logged event", () => {
    const result = runFaultScenario("stale-ttl-eviction", { ttlMs: 10000 });
    const model = buildSpaceTimeModel(result);
    expect(model.eventCount === result.events, "node count does not match log length");
    expect(model.cutoffs.length === result.evictions.count, "cutoff count does not match evictions");
    expect(model.spans.some((s) => s.kind === "replay"), "replay span missing");
    return `${model.eventCount} nodes, ${model.arrows.length} arrows`;
  });

  return tests;
}
