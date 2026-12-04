// RelayRoom app wiring.
//
// The engine (engine.js) is deterministic and clock driven. This file drives
// it from a page local scheduler: a virtual clock advanced in small chunks,
// four virtual devices with seeded behavior, the Message Lab, and the Code
// Validator. Everything runs in this tab with no network.

import {
  CODE_ALPHABET,
  HEARTBEAT_TTL_MS,
  LAB_CLIENTS,
  LAB_PRESETS,
  RelayEngine,
  charValue,
  checksumDigit,
  createRng,
  generateRoomCode,
  runScript,
  validateRoomCode
} from "./engine.js";

import {
  auditLog,
  trafficReport,
  threadReport,
  evictionReport,
  scriptCoverage,
  codeStrength,
  buildAnalyticsReport
} from "./analytics.js";

const $ = (id) => document.getElementById(id);

const LANE_IDS = LAB_CLIENTS.map((client) => client.id);
// A Map, not a plain object: a client id like "__proto__" must never resolve
// to an inherited Object.prototype member.
const NAMES = new Map(LAB_CLIENTS.map((client) => [client.id, client.label]));
const TYPE_LABELS = { send: "Send", join: "Join", leave: "Leave", heartbeat: "Ping" };
const MAX_STREAM_ROWS = 220;

const DEVICES = [
  {
    id: "orchid",
    label: "Orchid",
    device: "Phone",
    blurb: "Short field notes and quick pings.",
    pool: [
      "Signal looks clean from here.",
      "Logging a route check now.",
      "Anyone else seeing the delay?",
      "Field note: the north path is quiet.",
      "Copy that, keeping watch."
    ]
  },
  {
    id: "maple",
    label: "Maple",
    device: "Laptop",
    blurb: "Status lines and frequent replies.",
    pool: [
      "Composing the summary in a moment.",
      "Buffer is clear on my side.",
      "Rebuilt the queue, order held.",
      "That reply landed before my ping.",
      "Saving the trace for the report."
    ]
  },
  {
    id: "juniper",
    label: "Juniper",
    device: "Tablet",
    blurb: "Plans first, acknowledgements second.",
    pool: [
      "Plan sketch is up next.",
      "Acknowledged, waiting on Maple.",
      "Two hops, no drops so far.",
      "Marking the checklist item done.",
      "Order looks strict from here."
    ]
  },
  {
    id: "cobalt",
    label: "Cobalt",
    device: "Watch",
    blurb: "Tiny pings on a slow heartbeat.",
    pool: [
      "Tick. All quiet.",
      "Heartbeat steady.",
      "Battery fine, signal fine.",
      "Short hop, fast ack.",
      "Pinging to stay fresh."
    ]
  }
];

const REPLY_TEMPLATES = [
  "On seq {n}: same reading here.",
  "About seq {n}: checking now.",
  "Replying to seq {n}: agreed.",
  "On seq {n}: copy that."
];

const DEVICE_ICONS = {
  Phone:
    '<svg class="device-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><rect x="6" y="2.5" width="8" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 15.2h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  Laptop:
    '<svg class="device-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><rect x="4" y="4" width="12" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M2.5 16h15" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  Tablet:
    '<svg class="device-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><rect x="4.5" y="2.5" width="11" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8.5 15h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  Watch:
    '<svg class="device-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><rect x="5.5" y="5.5" width="9" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M7.5 5.5 8 2.5h4l.5 3M7.5 14.5 8 17.5h4l.5-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>'
};

function fmtMs(ms) {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
}

function fmtClock(ms) {
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  const tenths = Math.floor((ms % 1000) / 100);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

function pick(pool, rng) {
  return pool[Math.floor(rng() * pool.length)];
}

/* Room code tiles */

function renderCodeTiles(code) {
  const tiles = $("code-tiles");
  tiles.replaceChildren();
  [...code].forEach((character, index) => {
    const tile = document.createElement("span");
    tile.className = index === 5 ? "code-tile is-checksum" : "code-tile";
    tile.textContent = character;
    tiles.append(tile);
  });
  tiles.setAttribute("aria-label", `Room code ${[...code].join(" ")}, the last character is the checksum digit`);
}

/* Event rows, shared by the main stream and the lab stream */

function buildEventRow(event) {
  const li = document.createElement("li");
  li.className = "event";
  li.dataset.type = event.type;
  if (event.clientId && LANE_IDS.includes(event.clientId)) li.dataset.lane = event.clientId;
  if (event.type === "leave" && event.reason === "stale") li.dataset.stale = "true";

  const seq = document.createElement("span");
  seq.className = "event-seq";
  seq.textContent = String(event.seq).padStart(4, "0");

  const time = document.createElement("span");
  time.className = "event-time";
  time.textContent = fmtClock(event.time);

  const lane = document.createElement("span");
  lane.className = "event-lane";
  lane.textContent = event.clientId ? NAMES.get(event.clientId) ?? event.clientId : "Room";

  const type = document.createElement("span");
  type.className = "event-type";
  type.textContent = TYPE_LABELS[event.type] ?? event.type;

  const content = document.createElement("div");
  content.className = "event-content";
  if (event.clientId) content.dataset.laneName = NAMES.get(event.clientId) ?? event.clientId;

  const appendMeta = (text) => {
    const meta = document.createElement("span");
    meta.className = "event-meta";
    meta.textContent = text;
    content.append(meta);
  };

  if (event.type === "send") {
    const text = document.createElement("span");
    text.textContent = event.text;
    content.append(text);
    const recipients = event.members.filter((id) => id !== event.clientId).length;
    const bits = [event.kind];
    if (event.replyTo) bits.push(`reply to ${event.replyTo}`);
    bits.push(`${recipients} of ${event.members.length} lanes`);
    appendMeta(bits.join(", "));
  } else if (event.type === "join") {
    content.append(`${event.label} joined as ${event.device}.`);
    appendMeta(`${event.members.length} lanes present before.`);
  } else if (event.type === "leave") {
    const who = event.label ?? NAMES.get(event.clientId) ?? event.clientId ?? "A device";
    if (event.reason === "stale") {
      content.append(`${who} went silent for ${fmtMs(event.silentForMs)}.`);
    } else {
      content.append(`${who} left the room.`);
    }
    appendMeta(`reason: ${event.reason}`);
  } else {
    content.append("Ping.");
  }

  const fanout = document.createElement("div");
  fanout.className = "fanout";
  fanout.setAttribute("aria-hidden", "true");
  let lit = [];
  let self = null;
  if (event.type === "send") {
    lit = event.members.filter((id) => id !== event.clientId);
    self = event.clientId;
  } else if (event.type === "join") {
    lit = event.members;
    self = event.clientId;
  } else if (event.type === "leave") {
    lit = event.members.filter((id) => id !== event.clientId);
    self = event.clientId;
  } else if (event.type === "heartbeat") {
    self = event.clientId;
  }
  for (const id of LANE_IDS) {
    const cell = document.createElement("span");
    cell.className = "cell";
    if (id === self) cell.classList.add("is-self");
    else if (lit.includes(id)) cell.classList.add("is-lit");
    cell.style.setProperty("--cell-lane", `var(--lane-${id})`);
    fanout.append(cell);
  }

  li.append(seq, time, lane, type, content, fanout);
  return li;
}

/* Main simulation */

const sim = {
  roomCode: "",
  engine: null,
  devices: [],
  rng: null,
  running: true,
  speed: 1,
  lastReal: performance.now(),
  renderedCount: 0,
  follow: true,
  filters: { send: true, system: true, heartbeat: false },
  evictionNote: "",
  evictionAt: -999999
};

const streamList = $("stream-list");
const streamScroll = $("stream-scroll");

function newRoomCode() {
  const seed = (Math.random() * 0xffffffff) >>> 0;
  return generateRoomCode(createRng(seed));
}

function resetSim() {
  sim.rng = createRng((Math.random() * 0xffffffff) >>> 0);
  sim.engine = new RelayEngine({ roomCode: sim.roomCode });
  sim.devices = DEVICES.map((device, order) => ({
    ...device,
    order,
    present: true,
    stalled: false,
    sent: 0,
    received: 0,
    lastMessage: "",
    lastBeatAt: 0,
    nextBeat: 2400 + order * 300,
    nextSend: 2600 + sim.rng() * 5200,
    pending: []
  }));
  sim.renderedCount = 0;
  sim.evictionNote = "";
  sim.evictionAt = -999999;
  streamList.replaceChildren();
  for (const device of sim.devices) {
    sim.engine.join(device.id, { label: device.label, device: device.device });
  }
  drainStream();
  updateDeviceCards();
  updateStatus();
}

function advanceChunk(chunk) {
  const engine = sim.engine;
  const t0 = engine.time;
  const t1 = t0 + chunk;
  const due = [];
  for (const device of sim.devices) {
    if (!device.present) continue;
    // A stalled device goes fully quiet: no pings, no notes, no queued
    // replies. Anything less and it could not honestly go silent for the sweep.
    if (device.stalled) continue;
    if (device.nextBeat <= t1) {
      due.push({ t: device.nextBeat, device, kind: "beat" });
    }
    if (device.nextSend <= t1) {
      due.push({ t: device.nextSend, device, kind: "send" });
    }
    device.pending.forEach((item) => {
      if (item.t <= t1) due.push({ t: item.t, device, kind: "pending", item });
    });
  }
  due.sort((a, b) => a.t - b.t || a.device.order - b.device.order);
  for (const item of due) {
    engine.time = item.t;
    if (item.kind === "beat") {
      sim.engine.heartbeat(item.device.id);
      item.device.lastBeatAt = item.t;
      item.device.nextBeat = item.t + 3000;
    } else if (item.kind === "send") {
      const text = pick(item.device.pool, sim.rng);
      sim.engine.send(item.device.id, text, { kind: "note" });
      item.device.nextSend = item.t + 4000 + sim.rng() * 6000;
    } else {
      const index = item.device.pending.indexOf(item.item);
      if (index >= 0) item.device.pending.splice(index, 1);
      sim.engine.send(item.device.id, item.item.text, { kind: item.item.kind, replyTo: item.item.replyTo });
    }
  }
  engine.time = t1;
  const evicted = engine.sweep(t1);
  for (const id of evicted) {
    const device = sim.devices.find((d) => d.id === id);
    if (device) {
      device.present = false;
      device.pending = [];
      sim.evictionNote = `${device.label} went stale and was evicted.`;
      sim.evictionAt = t1;
    }
  }
}

function drainStream() {
  const newEvents = sim.engine.log.slice(sim.renderedCount);
  sim.renderedCount = sim.engine.log.length;
  if (newEvents.length === 0) return;
  for (const event of newEvents) {
    const row = buildEventRow(event);
    row.hidden = !streamFiltersAllow(event.type);
    streamList.append(row);
    if (event.type === "send") scheduleReactions(event);
  }
  while (streamList.children.length > MAX_STREAM_ROWS) {
    streamList.firstChild.remove();
  }
  if (sim.follow) streamScroll.scrollTop = streamScroll.scrollHeight;
}

function scheduleReactions(event) {
  const sender = sim.devices.find((device) => device.id === event.clientId);
  if (sender) {
    sender.sent += 1;
    sender.lastMessage = event.text;
  }
  // Devices react to notes. Reactions to reactions would cascade, so
  // acknowledgements and replies never trigger further reactions.
  if (event.kind !== "note") return;
  for (const other of sim.devices) {
    if (other.id === event.clientId || !other.present || other.stalled) continue;
    if (!event.members.includes(other.id)) continue;
    other.received += 1;
    if (other.pending.length >= 4) continue;
    const roll = sim.rng();
    if (roll < 0.4) {
      other.pending.push({
        t: event.time + 500 + sim.rng() * 1200,
        kind: "ack",
        text: `Ack, seq ${event.seq}.`,
        replyTo: event.seq
      });
    } else if (roll < 0.62) {
      const template = pick(REPLY_TEMPLATES, sim.rng);
      other.pending.push({
        t: event.time + 900 + sim.rng() * 1800,
        kind: "reply",
        text: template.replace("{n}", String(event.seq)),
        replyTo: event.seq
      });
    }
  }
}

function streamFiltersAllow(type) {
  if (type === "send") return sim.filters.send;
  if (type === "heartbeat") return sim.filters.heartbeat;
  return sim.filters.system;
}

function applyStreamFilters() {
  for (const row of streamList.children) {
    row.hidden = !streamFiltersAllow(row.dataset.type);
  }
}

function updateDeviceCards() {
  const laggingAfter = HEARTBEAT_TTL_MS * 0.6;
  for (const device of sim.devices) {
    const card = device.card;
    const age = sim.engine.time - device.lastBeatAt;
    let state = "active";
    if (!device.present) state = "offline";
    else if (device.stalled) state = "stalled";
    else if (age > laggingAfter) state = "lagging";
    card.dataset.state = state;
    card.querySelector('[data-field="status"]').textContent =
      state === "offline" ? "Offline" : state === "stalled" ? "Stalled" : state === "lagging" ? "Lagging" : "Active";
    card.querySelector('[data-field="age"]').textContent = device.present ? fmtMs(age) : "gone";
    card.querySelector('[data-field="sent"]').textContent = String(device.sent);
    card.querySelector('[data-field="got"]').textContent = String(device.received);
    card.querySelector('[data-field="last"]').textContent = device.lastMessage || "No messages yet.";
    const button = card.querySelector('[data-field="action"]');
    if (!device.present) {
      button.textContent = "Rejoin";
      button.setAttribute("aria-label", `Rejoin the room as ${device.label}`);
    } else if (device.stalled) {
      button.textContent = "Resume";
      button.setAttribute("aria-label", `Resume heartbeats for ${device.label}`);
    } else {
      button.textContent = "Stall";
      button.setAttribute("aria-label", `Stall heartbeats for ${device.label}`);
    }
  }
}

function updateStatus() {
  const present = sim.devices.filter((device) => device.present).length;
  const sends = sim.engine.stats().counts.send;
  const parts = [
    sim.running ? "Running" : "Paused",
    `${present} of ${sim.devices.length} devices active`,
    `${sends} messages relayed`
  ];
  if (sim.evictionNote && sim.engine.time - sim.evictionAt < 12000) parts.push(sim.evictionNote);
  $("sim-status").textContent = `${parts.join(". ")}.`;
}

function buildDeviceCards() {
  const grid = $("device-grid");
  grid.replaceChildren();
  for (const device of DEVICES) {
    const card = document.createElement("article");
    card.className = "device-card";
    card.dataset.lane = device.id;
    card.dataset.state = "active";

    const head = document.createElement("div");
    head.className = "device-head";
    head.innerHTML = DEVICE_ICONS[device.device] ?? "";
    const nameWrap = document.createElement("div");
    const name = document.createElement("p");
    name.className = "device-name";
    name.textContent = device.label;
    const kind = document.createElement("p");
    kind.className = "device-kind";
    kind.textContent = device.device;
    nameWrap.append(name, kind);
    const status = document.createElement("span");
    status.className = "device-status";
    const dot = document.createElement("span");
    dot.className = "status-dot";
    const statusText = document.createElement("span");
    statusText.setAttribute("data-field", "status");
    statusText.textContent = "Active";
    status.append(dot, statusText);
    head.append(nameWrap, status);

    const blurb = document.createElement("p");
    blurb.className = "device-blurb";
    blurb.textContent = device.blurb;

    const metrics = document.createElement("div");
    metrics.className = "device-metrics";
    const metric = (label, field) => {
      const span = document.createElement("span");
      span.append(label, " ");
      const strong = document.createElement("strong");
      strong.setAttribute("data-field", field);
      strong.textContent = "0";
      span.append(strong);
      return span;
    };
    metrics.append(metric("Ping", "age"), metric("Sent", "sent"), metric("Got", "got"));

    const last = document.createElement("p");
    last.className = "device-last";
    last.setAttribute("data-field", "last");
    last.textContent = "No messages yet.";

    const action = document.createElement("button");
    action.type = "button";
    action.className = "btn btn-small device-action";
    action.setAttribute("data-field", "action");
    action.textContent = "Stall";
    action.addEventListener("click", () => {
      // Resolve the runtime copy: resetSim rebuilds sim.devices from the
      // template list, so the closure must not mutate the template itself.
      const runtime = sim.devices.find((candidate) => candidate.id === device.id);
      if (!runtime) return;
      if (!runtime.present) {
        const result = sim.engine.join(runtime.id, { label: runtime.label, device: runtime.device });
        if (result.ok) {
          runtime.present = true;
          runtime.stalled = false;
          runtime.lastBeatAt = sim.engine.time;
          runtime.nextBeat = sim.engine.time + 800;
          runtime.nextSend = sim.engine.time + 1500 + sim.rng() * 3000;
        }
      } else if (!runtime.stalled) {
        runtime.stalled = true;
      } else {
        runtime.stalled = false;
        runtime.nextBeat = sim.engine.time + 800;
      }
      updateDeviceCards();
    });

    card.append(head, blurb, metrics, last, action);
    grid.append(card);
    device.card = card;
  }
}

function stepFrame() {
  const now = performance.now();
  const dtReal = Math.min(now - sim.lastReal, 250);
  sim.lastReal = now;
  if (sim.running) {
    let remaining = dtReal * sim.speed;
    let guard = 0;
    while (remaining > 0.01 && guard < 40) {
      const chunk = Math.min(remaining, 100);
      advanceChunk(chunk);
      remaining -= chunk;
      guard += 1;
    }
    drainStream();
    updateStatus();
  }
  updateDeviceCards();
}

/* Message Lab */

const lab = {
  roomCode: "",
  engine: null,
  steps: [],
  cursor: 0,
  renderedLog: 0
};

const OP_CHOICES = [
  { value: "send", label: "Send" },
  { value: "join", label: "Join" },
  { value: "leave", label: "Leave" },
  { value: "heartbeat", label: "Heartbeat" },
  { value: "advance", label: "Advance Clock" },
  { value: "replay", label: "Replay" }
];

const OP_DEFAULTS = {
  send: { client: "maple", text: "A scripted note." },
  join: { client: "juniper" },
  leave: { client: "juniper" },
  heartbeat: { client: "orchid" },
  advance: { ms: 4000 },
  replay: { fromSeq: 0 }
};

function labReset(message) {
  lab.engine = new RelayEngine({ roomCode: lab.roomCode });
  lab.cursor = 0;
  lab.renderedLog = 0;
  $("lab-trace").replaceChildren();
  $("lab-stream").replaceChildren();
  $("lab-status").textContent = message ?? "The lab room is fresh.";
}

function loadPreset(name) {
  lab.steps = LAB_PRESETS[name].map((step) => ({ ...step }));
  labReset();
  renderLabSteps();
  $("lab-status").textContent = `Loaded the ${name} preset, ${lab.steps.length} steps. Run One Step or Run All Steps.`;
}

function renderLabSteps() {
  const list = $("lab-steps");
  list.replaceChildren();
  lab.steps.forEach((step, index) => {
    const li = document.createElement("li");
    li.className = "lab-step";

    const no = document.createElement("span");
    no.className = "step-no";
    no.textContent = String(index + 1);

    const opSelect = document.createElement("select");
    opSelect.className = "select";
    opSelect.setAttribute("aria-label", `Step ${index + 1} action`);
    for (const choice of OP_CHOICES) {
      const option = document.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      if (step.op === choice.value) option.selected = true;
      opSelect.append(option);
    }
    opSelect.addEventListener("change", () => {
      const next = { op: opSelect.value, ...OP_DEFAULTS[opSelect.value] };
      lab.steps[index] = next;
      renderLabSteps();
    });

    const clientSelect = document.createElement("select");
    clientSelect.className = "select";
    clientSelect.setAttribute("aria-label", `Step ${index + 1} device`);
    for (const client of LAB_CLIENTS) {
      const option = document.createElement("option");
      option.value = client.id;
      option.textContent = `${client.label} ${client.device}`;
      if ((step.client ?? "orchid") === client.id) option.selected = true;
      clientSelect.append(option);
    }
    clientSelect.addEventListener("change", () => {
      lab.steps[index].client = clientSelect.value;
    });
    if (step.op === "advance" || step.op === "replay") clientSelect.hidden = true;

    const input = document.createElement("input");
    input.className = "input";
    if (step.op === "send") {
      input.type = "text";
      input.value = step.text ?? "";
      input.placeholder = "Message text";
      input.setAttribute("aria-label", `Step ${index + 1} message text`);
      input.addEventListener("input", () => {
        lab.steps[index].text = input.value;
      });
    } else if (step.op === "advance") {
      input.type = "number";
      input.min = "0";
      input.step = "0.5";
      input.value = String((step.ms ?? 0) / 1000);
      input.setAttribute("aria-label", `Step ${index + 1} clock advance in seconds`);
      input.addEventListener("input", () => {
        const seconds = Number(input.value);
        lab.steps[index].ms = Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : 0;
      });
    } else if (step.op === "replay") {
      input.type = "number";
      input.min = "0";
      input.step = "1";
      input.value = String(step.fromSeq ?? 0);
      input.setAttribute("aria-label", `Step ${index + 1} replay start sequence`);
      input.addEventListener("input", () => {
        const from = Number(input.value);
        lab.steps[index].fromSeq = Number.isFinite(from) && from >= 0 ? Math.floor(from) : 0;
      });
    } else {
      input.hidden = true;
    }

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "step-remove";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove step ${index + 1}`);
    remove.addEventListener("click", () => {
      lab.steps.splice(index, 1);
      // Removing a step at or before the cursor must not silently skip the
      // step that slides into its place on the next run.
      if (index < lab.cursor) lab.cursor -= 1;
      if (lab.cursor > lab.steps.length) lab.cursor = lab.steps.length;
      renderLabSteps();
    });

    li.append(no, opSelect, clientSelect, input, remove);
    list.append(li);
  });
}

function clientLabel(id) {
  return NAMES.get(id) ?? id;
}

function explainTrace(entry) {
  if (!entry.ok) return `Rejected. ${entry.reason ?? "The step did not go through."}`;
  const who = clientLabel(entry.clientId);
  switch (entry.op) {
    case "join":
      return `Accepted at sequence ${entry.seq}. ${entry.label ?? who} enters the room.`;
    case "leave":
      return `Recorded at sequence ${entry.seq}. ${who} leaves (${entry.reason}).`;
    case "send": {
      const recipients = entry.members ? entry.members.filter((id) => id !== entry.clientId).length : 0;
      return `Accepted at sequence ${entry.seq}, sender sequence ${entry.senderSeq}, ${recipients} lanes receive it.`;
    }
    case "heartbeat":
      return `Ping recorded at sequence ${entry.seq}. ${who} stays fresh.`;
    case "advance": {
      if (entry.evicted && entry.evicted.length > 0) {
        const names = entry.evicted.map(clientLabel).join(", ");
        return `Clock moved ${fmtMs(entry.ms)}. The sweep evicted ${names} for silence.`;
      }
      return `Clock moved ${fmtMs(entry.ms)}. Nobody went stale.`;
    }
    case "replay":
      if (entry.count > 0) {
        return `Returned ${entry.count} events, sequences ${entry.first} to ${entry.last}.`;
      }
      return "Nothing to replay after that sequence.";
    default:
      return entry.reason ?? "Unknown step.";
  }
}

function appendLabTrace(entries) {
  const traceList = $("lab-trace");
  for (const entry of entries) {
    const li = document.createElement("li");
    li.className = "trace-entry";
    li.dataset.ok = String(entry.ok);
    li.dataset.op = String(entry.op);
    const no = document.createElement("span");
    no.className = "step-no";
    no.textContent = String(entry.step);
    const body = document.createElement("div");
    const text = document.createElement("span");
    text.textContent = explainTrace(entry);
    const op = document.createElement("span");
    op.className = "trace-op";
    op.textContent = `op: ${entry.op}`;
    body.append(text, op);
    li.append(no, body);
    traceList.append(li);
  }
}

function appendLabEvents() {
  const stream = $("lab-stream");
  const newEvents = lab.engine.log.slice(lab.renderedLog);
  lab.renderedLog = lab.engine.log.length;
  for (const event of newEvents) stream.append(buildEventRow(event));
  while (stream.children.length > MAX_STREAM_ROWS) stream.firstChild.remove();
  stream.scrollTop = stream.scrollHeight;
}

function runLabSteps(steps, label, stepOffset = 0) {
  const result = runScript(lab.engine, steps);
  // runScript numbers steps from one within its own batch; shift them back to
  // absolute script positions so the trace quotes the numbers the list shows.
  if (stepOffset > 0) {
    for (let i = 0; i < result.trace.length; i += 1) {
      result.trace[i].step = stepOffset + i + 1;
    }
  }
  appendLabTrace(result.trace);
  appendLabEvents();
  const accepted = result.trace.filter((entry) => entry.ok).length;
  const rejected = result.trace.length - accepted;
  if (label === "all") {
    $("lab-status").textContent = `Ran ${result.trace.length} steps: ${accepted} accepted, ${rejected} rejected.`;
  } else if (result.trace.length > 0) {
    $("lab-status").textContent = `Step ${result.trace[0].step}: ${result.trace[0].ok ? "accepted" : "rejected"}.`;
  }
}

function labInit() {
  lab.roomCode = newRoomCode();
  $("lab-code").textContent = `Room ${lab.roomCode}`;
  loadPreset("ordering");
}

/* Code Validator */

const validatorInput = $("validator-input");
const verdict = $("verdict");

function setCheck(id, state, text) {
  const check = $(id);
  check.dataset.state = state;
  check.querySelector("dd").textContent = text;
}

function updateValidator() {
  const raw = validatorInput.value;
  if (raw.trim() === "") {
    verdict.textContent = "Type a six character code.";
    verdict.removeAttribute("data-valid");
    setCheck("check-format", "idle", "Six characters.");
    setCheck("check-charset", "idle", "From the 31 character alphabet.");
    setCheck("check-checksum", "idle", "The sixth character matches the weighted sum.");
    return;
  }
  const result = validateRoomCode(raw);
  const checks = result.checks;
  if (checks.format) setCheck("check-format", "pass", "Six characters.");
  else setCheck("check-format", "fail", result.code ? `${result.code.length} characters after cleanup.` : "Six characters.");

  if (checks.format && checks.charset) setCheck("check-charset", "pass", "Every character is in the alphabet.");
  else if (checks.format) {
    const bad = [...result.code].find((character) => charValue(character) < 0);
    setCheck("check-charset", "fail", `${bad} is not in the alphabet.`);
  } else setCheck("check-charset", "idle", "Waiting on format.");

  if (checks.format && checks.charset) {
    const expected = checksumDigit(result.code.slice(0, 5));
    setCheck("check-checksum", checks.checksum ? "pass" : "fail", `Expected ${expected}, found ${result.code[5]}.`);
  } else setCheck("check-checksum", "idle", "Waiting on format and charset.");

  verdict.textContent = result.reason;
  verdict.dataset.valid = String(result.valid);
}

function setStat(key, value) {
  const field = document.querySelector(`#sweep-results [data-stat="${key}"]`);
  if (field) field.textContent = value;
}

function runSweep() {
  const button = $("btn-sweep");
  button.disabled = true;
  const started = performance.now();
  const rng = createRng(20261029);
  const seen = new Set();
  let valid = 0;
  for (let i = 0; i < 1000; i += 1) {
    const code = generateRoomCode(rng);
    if (validateRoomCode(code).valid) valid += 1;
    seen.add(code);
  }
  let rejected = 0;
  for (const code of seen) {
    for (let position = 0; position < 6; position += 1) {
      const mutated =
        code.slice(0, position) +
        CODE_ALPHABET[(charValue(code[position]) + 1) % CODE_ALPHABET.length] +
        code.slice(position + 1);
      if (!validateRoomCode(mutated).valid) rejected += 1;
    }
  }
  const elapsed = performance.now() - started;
  setStat("generated", "1,000");
  setStat("valid", String(valid));
  setStat("unique", String(seen.size));
  setStat("mutations", String(rejected));
  setStat("time", elapsed < 10 ? `${elapsed.toFixed(1)} ms` : `${Math.round(elapsed)} ms`);
  button.disabled = false;
}

/* Room Analytics ---------------------------------------------------- */

const PRESET_SCRIPTS = {
  ordering: LAB_PRESETS.ordering,
  eviction: LAB_PRESETS.eviction,
  replay: LAB_PRESETS.replay
};

function presetLog(name) {
  const engine = new RelayEngine({ roomCode: generateRoomCode(createRng(4242)) });
  runScript(engine, PRESET_SCRIPTS[name]);
  return engine.log;
}

function analyticsLog(source) {
  if (!Object.prototype.hasOwnProperty.call(PRESET_SCRIPTS, source)) {
    return sim.engine ? sim.engine.log.slice() : [];
  }
  return presetLog(source);
}

function analyticsTableBody(id, rows) {
  const host = $(id);
  if (!host) return;
  host.replaceChildren();
  for (const [label, value] of rows) {
    const tr = document.createElement("tr");
    const left = document.createElement("td");
    left.textContent = String(label);
    const right = document.createElement("td");
    right.textContent = String(value);
    tr.append(left, right);
    host.appendChild(tr);
  }
}

function renderAnalytics() {
  const rawSource = $("analytics-source")?.value ?? "";
  const source = Object.prototype.hasOwnProperty.call(PRESET_SCRIPTS, rawSource) ? rawSource : "live";
  const rawSample = Number($("analytics-sample")?.value);
  const sample = Number.isFinite(rawSample) && rawSample > 0 ? rawSample : 1000;
  const log = analyticsLog(source);
  const script = source === "live" ? null : PRESET_SCRIPTS[source];
  const report = buildAnalyticsReport(log, { script, audit: { strictMembership: false } });
  const strength = codeStrength(sample);

  const sampleOut = $("analytics-sample-out");
  if (sampleOut) sampleOut.textContent = String(sample);

  $("analytics-summary").textContent =
    `${report.eventCount} events audited, ${report.valid ? "no integrity violations" : report.audit.violationCount + " violations"}, ` +
    `${report.traffic.counts.send} sends, ${report.threads.threads.length} reply threads, ` +
    `${report.evictions.evictionCount} stale evictions, code detection ${strength.detectionFraction}.`;

  $("analytics-integrity").textContent = report.valid
    ? "Sequence order, clock, sender counters and membership all pass."
    : `${report.audit.violationCount} violations found in the log.`;
  analyticsTableBody("analytics-integrity-body", [
    ["Events", report.audit.eventCount],
    ["Last sequence", report.audit.lastSeq],
    ["Violations", report.audit.violationCount],
    ["Time span (ms)", report.audit.timeSpanMs],
    ["Events per second", report.density],
    ["Valid", report.valid ? "yes" : "no"]
  ]);

  $("analytics-traffic").textContent =
    `${report.traffic.clients.length} devices, ${report.traffic.totalBytes} message bytes, ` +
    `mean heartbeat gap ${report.traffic.heartbeatGaps.meanMs} ms, max ${report.traffic.heartbeatGaps.maxMs} ms.`;
  const trafficHost = $("analytics-traffic-body");
  if (trafficHost) {
    trafficHost.replaceChildren();
    for (const row of report.traffic.clients) {
      const tr = document.createElement("tr");
      for (const value of [row.clientId, row.sends, row.heartbeats, row.bytes]) {
        const td = document.createElement("td");
        td.textContent = String(value);
        tr.appendChild(td);
      }
      trafficHost.appendChild(tr);
    }
    if (report.traffic.clients.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "No events yet.";
      tr.appendChild(td);
      trafficHost.appendChild(tr);
    }
  }

  $("analytics-threads").textContent =
    `${report.threads.sendCount} sends, ${report.threads.rootCount} roots, ` +
    `${report.threads.replyCount} replies, ${report.threads.orphanCount} orphans, ` +
    `deepest thread ${report.threads.maxDepth} levels.`;
  analyticsTableBody("analytics-threads-body", [
    ["Send events", report.threads.sendCount],
    ["Root threads", report.threads.rootCount],
    ["Replies", report.threads.replyCount],
    ["Orphan replies", report.threads.orphanCount],
    ["Largest thread", report.threads.largestThread ? report.threads.largestThread.size : 0],
    ["Max depth", report.threads.maxDepth],
    ["Stale evictions", report.evictions.evictionCount],
    ["Mean silent (ms)", report.evictions.meanSilentForMs]
  ]);

  const coverage = report.script;
  $("analytics-strength").textContent =
    `${strength.sampleSize} codes over a ${strength.baseSpaceApprox} base space, ` +
    `${strength.rejectedMutations} of ${strength.mutationCount} single character mutations rejected.`;
  analyticsTableBody("analytics-strength-body", [
    ["Sample size", strength.sampleSize],
    ["Unique codes", strength.uniqueCount],
    ["Valid codes", strength.validCount],
    ["Alphabet size", strength.alphabetSize],
    ["Base space", strength.baseSpaceApprox],
    ["Mutations rejected", `${strength.rejectedMutations} / ${strength.mutationCount}`],
    ["Detection fraction", strength.detectionFraction],
    ["Script steps", coverage ? coverage.stepCount : "live room"],
    ["Ops covered", coverage ? `${coverage.coveredDimensions} / ${coverage.totalDimensions}` : "n/a"],
    ["Coverage fraction", coverage ? coverage.coverageFraction : "n/a"],
    ["Replay exercised", coverage ? (coverage.exercisesReplay ? "yes" : "no") : "n/a"]
  ]);
}

const JUDGE_SCRIPT = [
  { op: "join", client: "orchid" },
  { op: "join", client: "maple" },
  { op: "join", client: "juniper" },
  { op: "join", client: "cobalt" },
  { op: "send", client: "orchid", text: "Incident bridge open." },
  { op: "send", client: "maple", text: "Queue mirror is clean." },
  { op: "send", client: "juniper", kind: "reply", replyTo: 5, text: "On seq 5: order is visible." },
  { op: "send", client: "cobalt", kind: "ack", replyTo: 6, text: "Ack, seq 6." },
  { op: "join", client: "maple" },
  { op: "send", client: "ghost", text: "A ghost write must fail." },
  { op: "advance", ms: 3000 },
  { op: "heartbeat", client: "orchid" },
  { op: "heartbeat", client: "maple" },
  { op: "heartbeat", client: "juniper" },
  { op: "heartbeat", client: "cobalt" },
  { op: "send", client: "orchid", text: "First checkpoint held." },
  { op: "advance", ms: 4000 },
  { op: "heartbeat", client: "orchid" },
  { op: "heartbeat", client: "maple" },
  { op: "heartbeat", client: "juniper" },
  { op: "send", client: "maple", text: "Second checkpoint held." },
  { op: "advance", ms: 4000 },
  { op: "heartbeat", client: "orchid" },
  { op: "heartbeat", client: "maple" },
  { op: "heartbeat", client: "juniper" },
  { op: "advance", ms: 4500 },
  { op: "send", client: "cobalt", text: "Still here?" },
  { op: "send", client: "orchid", text: "Cobalt missed the handoff." },
  { op: "send", client: "juniper", kind: "reply", replyTo: 17, text: "On seq 17: the gap is explained." },
  { op: "join", client: "cobalt" },
  { op: "replay", fromSeq: 12 },
  { op: "heartbeat", client: "cobalt" },
  { op: "advance", ms: 4500 },
  { op: "heartbeat", client: "orchid" },
  { op: "heartbeat", client: "maple" },
  { op: "heartbeat", client: "juniper" },
  { op: "heartbeat", client: "cobalt" },
  { op: "send", client: "maple", kind: "ack", replyTo: 22, text: "Ack, seq 22." },
  { op: "advance", ms: 5000 },
  { op: "send", client: "orchid", text: "Final checkpoint is open." },
  { op: "heartbeat", client: "orchid" },
  { op: "heartbeat", client: "maple" },
  { op: "heartbeat", client: "juniper" },
  { op: "heartbeat", client: "cobalt" },
  { op: "advance", ms: 5000 },
  { op: "send", client: "maple", kind: "reply", replyTo: 31, text: "On seq 31: thirty seconds closed in order." }
];

function setJudgeText(id, value) {
  const node = $(id);
  if (node) node.textContent = String(value);
}

function appendJudgeHighlight(list, text) {
  const item = document.createElement("li");
  item.textContent = text;
  list.appendChild(item);
}

function runJudgeDemo() {
  const button = $("btn-judge-demo");
  if (button) button.disabled = true;
  try {
    const roomCode = generateRoomCode(createRng(303030));
    const engine = new RelayEngine({ roomCode });
    const { trace, replay } = runScript(engine, JUDGE_SCRIPT);
    const report = buildAnalyticsReport(engine.log, {
      script: JUDGE_SCRIPT,
      audit: { strictMembership: true },
      traffic: { heartbeatTtlMs: HEARTBEAT_TTL_MS }
    });
    const accepted = trace.filter((entry) => entry.ok).length;
    const rejected = trace.length - accepted;
    const replayEntry = trace.find((entry) => entry.op === "replay") ?? null;
    const replayCount = replayEntry && Number.isInteger(replayEntry.count) ? replayEntry.count : 0;
    const replayConsecutive = replay.length > 0 && replay.every((event, index) =>
      index === 0 || event.seq === replay[index - 1].seq + 1);
    const passed = report.valid
      && report.evictions.evictionCount === 1
      && rejected === 3
      && replayCount > 0
      && replayConsecutive
      && engine.time === 30000;

    const verdict = $("judge-verdict");
    if (verdict) {
      verdict.textContent = passed
        ? "PASS: eviction, replay and integrity proven."
        : "CHECK: inspect the computed audit.";
      verdict.dataset.state = passed ? "pass" : "check";
    }
    setJudgeText(
      "judge-summary",
      `${fmtMs(engine.time)} in room ${engine.roomCode}: ${accepted} accepted, ${rejected} rejected, ` +
      `${report.evictions.evictionCount} stale eviction, ${replayCount} replayed events, ` +
      `${report.audit.violationCount} audit violations.`
    );
    setJudgeText("judge-metric-events", report.eventCount);
    setJudgeText("judge-metric-accepted", accepted);
    setJudgeText("judge-metric-rejected", rejected);
    setJudgeText("judge-metric-evictions", report.evictions.evictionCount);
    setJudgeText("judge-metric-replay", replayCount);
    setJudgeText("judge-metric-violations", report.audit.violationCount);

    const timeline = $("judge-timeline");
    if (timeline) {
      timeline.replaceChildren();
      appendJudgeHighlight(
        timeline,
        `Strict ordering reached sequence ${report.audit.lastSeq} with ${report.traffic.counts.send} sends across ${report.traffic.clients.length} lanes.`
      );
      const stale = engine.log.find((event) => event.type === "leave" && event.reason === "stale");
      if (stale) {
        appendJudgeHighlight(
          timeline,
          `${clientLabel(stale.clientId)} was swept at sequence ${stale.seq} after ${fmtMs(stale.silentForMs)} silent.`
        );
      } else {
        appendJudgeHighlight(timeline, "No stale sweep appeared in the computed log.");
      }
      if (replayEntry) {
        appendJudgeHighlight(
          timeline,
          `Rejoin replay returned ${replayCount} events, sequences ${replayEntry.first} to ${replayEntry.last}, consecutive order ${replayConsecutive ? "held" : "broken"}.`
        );
      }
      appendJudgeHighlight(
        timeline,
        `Log audit computed ${report.audit.violationCount} violations over ${report.eventCount} frozen events.`
      );
    }
  } catch (error) {
    const verdict = $("judge-verdict");
    if (verdict) {
      verdict.textContent = "ERROR: the demo run did not complete.";
      verdict.dataset.state = "error";
    }
    setJudgeText("judge-summary", error instanceof Error ? error.message : String(error));
  } finally {
    if (button) button.disabled = false;
  }
}

/* Protocol Stress and Space-Time Lab ------------------------------ */

// The lab module is optional: if protocol-lab.js is absent the section
// stays hidden and the rest of the page is untouched.
const proto = {
  module: null,
  results: [],
  scenario: "clean-interleave",
  ttlMs: HEARTBEAT_TTL_MS,
  lane: ""
};

const SVG_NS = "http://www.w3.org/2000/svg";
const ST_LANE_X = [150, 300, 450, 600];
const ST_TOP = 46;
const ST_HEIGHT = 330;
const ST_BOTTOM = 26;

function protoSelectedResult() {
  return proto.results.find((result) => result.ok && result.id === proto.scenario) ?? null;
}

function protoState() {
  return { roomCode: sim.roomCode, ttlMs: proto.ttlMs, lane: proto.lane, scenario: proto.scenario };
}

function protoAuditRecord() {
  const mod = proto.module;
  const state = protoState();
  return mod.auditRecord(mod.protocolStateKey(state), () =>
    mod.buildAuditPayload({ state, results: proto.results, selected: proto.scenario }));
}

function updateProtocolSummary() {
  const accepted = proto.results.reduce((sum, r) => sum + r.accepted, 0);
  const rejected = proto.results.reduce((sum, r) => sum + r.rejected, 0);
  const evictions = proto.results.reduce((sum, r) => sum + r.evictions.count, 0);
  const violations = proto.results.reduce((sum, r) => sum + r.auditViolations, 0);
  const storm = proto.results.find((r) => r.checksum);
  const catchRate = storm ? `${Math.round(storm.checksum.catchRate * 1000) / 10}%` : "n/a";
  $("protocol-summary").textContent =
    `${proto.results.length} scenarios at ttl ${fmtMs(proto.ttlMs)}: ${accepted} accepted, ` +
    `${rejected} rejected, ${evictions} stale evictions, checksum catch rate ${catchRate}, ` +
    `${violations} audit violations.`;
}

function renderProtocolTable() {
  const body = $("protocol-table-body");
  if (!body) return;
  body.replaceChildren();
  for (const result of proto.results) {
    const tr = document.createElement("tr");
    if (result.id === proto.scenario) tr.dataset.active = "true";
    const top = result.reasonHistogram.length
      ? `${result.reasonHistogram[0].reason} x${result.reasonHistogram[0].count}`
      : "none";
    const cells = [
      result.title,
      result.steps,
      result.accepted,
      result.rejected,
      top,
      result.evictions.count,
      result.evictions.precision,
      result.replay.expectedCount ? `${result.replay.returned}/${result.replay.expectedCount}` : "-",
      result.checksum ? result.checksum.catchRate : "-",
      result.auditViolations
    ];
    for (const cell of cells) {
      const td = document.createElement("td");
      td.textContent = String(cell);
      tr.appendChild(td);
    }
    tr.addEventListener("click", () => {
      proto.scenario = result.id;
      syncProtocolControls();
      renderProtocolSelection();
    });
    body.appendChild(tr);
  }
}

function renderSpaceTimeDiagram() {
  const svg = $("protocol-diagram-svg");
  const detail = $("protocol-node-detail");
  if (!svg) return;
  svg.replaceChildren();
  const result = protoSelectedResult();
  if (!result || typeof document.createElementNS !== "function") {
    if (detail) {
      detail.textContent = result
        ? "The space-time diagram needs SVG support in this browser."
        : "No scenario result to draw.";
    }
    return;
  }
  const model = proto.module.buildSpaceTimeModel(result, { highlightLane: proto.lane });
  const usableH = ST_HEIGHT - ST_TOP - ST_BOTTOM;
  const yOf = (t) => (model.maxTime > 0 ? ST_TOP + (t / model.maxTime) * usableH : ST_TOP + usableH);
  const laneX = (index) => ST_LANE_X[index] ?? 0;
  const el = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const dimmed = (lane) => proto.lane !== "" && lane !== proto.lane;

  svg.setAttribute("viewBox", `0 0 720 ${ST_HEIGHT}`);

  for (const span of model.spans) {
    const y1 = yOf(span.fromTime) - 5;
    const y2 = yOf(span.toTime) + 5;
    if (span.kind === "silent" && span.laneIndex >= 0) {
      svg.appendChild(el("rect", {
        x: laneX(span.laneIndex) - 20, y: y1, width: 40, height: y2 - y1, rx: 6,
        "class": "st-span-silent"
      }));
    } else if (span.kind === "replay") {
      const laneWide = span.laneIndex >= 0;
      svg.appendChild(el("rect", {
        x: laneWide ? laneX(span.laneIndex) - 20 : 108, y: y1,
        width: laneWide ? 40 : 574, height: y2 - y1, rx: 6,
        "class": "st-span-replay"
      }));
    }
  }

  for (const tick of model.ticks) {
    const ty = yOf(tick.time);
    svg.appendChild(el("line", { x1: 96, x2: 682, y1: ty, y2: ty, "class": "st-tick" }));
    const label = el("text", { x: 88, y: ty + 3, "class": "st-tick-label", "text-anchor": "end" });
    label.textContent = tick.label;
    svg.appendChild(label);
  }

  model.lanes.forEach((lane, index) => {
    const x = laneX(index);
    const lifeline = el("line", {
      x1: x, x2: x, y1: ST_TOP - 4, y2: ST_TOP + usableH, "class": "st-life"
    });
    if (dimmed(lane)) lifeline.setAttribute("class", "st-life st-dim");
    svg.appendChild(lifeline);
    const name = el("text", {
      x, y: ST_TOP - 14, "class": dimmed(lane) ? "st-lane-label st-dim" : "st-lane-label",
      "text-anchor": "middle"
    });
    name.textContent = NAMES.get(lane) ?? lane;
    svg.appendChild(name);
  });

  for (const arrow of model.arrows) {
    if (arrow.fromIndex < 0 || arrow.toIndex < 0) continue;
    const ay = yOf(arrow.time);
    const x1 = laneX(arrow.fromIndex);
    const x2 = laneX(arrow.toIndex);
    const dir = x2 > x1 ? 1 : -1;
    const lane = model.lanes[arrow.toIndex];
    const arrowClass = `st-arrow st-arrow-${arrow.kind}${dimmed(lane) && dimmed(model.lanes[arrow.fromIndex]) ? " st-dim" : ""}`;
    svg.appendChild(el("line", {
      x1: x1 + dir * 8, y1: ay, x2: x2 - dir * 10, y2: ay, "class": arrowClass
    }));
    svg.appendChild(el("path", {
      d: `M ${x2 - dir * 10} ${ay - 4} L ${x2 - dir * 2} ${ay} L ${x2 - dir * 10} ${ay + 4} Z`,
      "class": `st-arrowhead st-arrow-${arrow.kind}`
    }));
  }

  for (const node of model.nodes) {
    if (node.laneIndex < 0) continue;
    const g = el("g", {
      "class": "st-node",
      "data-lane": node.lane,
      "data-type": node.type,
      "data-seq": node.seq,
      tabindex: "0",
      focusable: "true",
      role: "button",
      "aria-label": node.label
    });
    g.appendChild(el("circle", {
      cx: laneX(node.laneIndex),
      cy: yOf(node.time),
      r: node.type === "heartbeat" ? 3 : 5.5
    }));
    const title = el("title", {});
    title.textContent = node.label;
    g.appendChild(title);
    const showDetail = () => {
      if (detail) detail.textContent = node.label;
    };
    g.addEventListener("focus", showDetail);
    g.addEventListener("click", showDetail);
    if (dimmed(node.lane)) g.classList.add("st-dim");
    svg.appendChild(g);
  }

  for (const cut of model.cutoffs) {
    if (cut.laneIndex < 0) continue;
    const x = laneX(cut.laneIndex);
    const cy = yOf(cut.time);
    svg.appendChild(el("path", {
      d: `M ${x - 7} ${cy - 7} L ${x + 7} ${cy + 7} M ${x + 7} ${cy - 7} L ${x - 7} ${cy + 7}`,
      "class": "st-cut"
    }));
  }

  if (detail && model.eventCount > 0) {
    detail.textContent = `${model.eventCount} events across ${model.lanes.length} lanes. Focus or tap a node for its trace.`;
  }
}

function updateDigestLine() {
  const line = $("protocol-digest");
  if (!line) return;
  line.textContent = `sha256 ${protoAuditRecord().digest}`;
}

function renderProtocolSelection() {
  renderProtocolTable();
  renderSpaceTimeDiagram();
  updateProtocolSummary();
  updateDigestLine();
}

function renderProtocolSuite() {
  proto.results = proto.module.compareFaultScenarios({
    ttlMs: proto.ttlMs,
    roomCode: sim.roomCode
  });
  renderProtocolSelection();
}

function copyToClipboard(text) {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {}, () => {});
    }
  } catch {
    // Clipboard access is optional; the preview pane always shows the text.
  }
}

function protoExport(format) {
  const mod = proto.module;
  const record = protoAuditRecord();
  const out = $("protocol-export-out");
  const status = $("protocol-export-status");
  let text = "";
  if (format === "json") text = mod.exportAuditJSON(record);
  else if (format === "csv") text = mod.exportAuditCSV(record);
  else text = mod.exportAuditMarkdown(record);
  if (out) out.textContent = text;
  copyToClipboard(text);
  if (status) status.textContent = `${format.toUpperCase()} export ready, sha256 ${record.digest.slice(0, 16)}...`;
}

function protoShareLink() {
  const mod = proto.module;
  const out = $("protocol-export-out");
  const status = $("protocol-export-status");
  const hash = mod.encodeHashState(protoState());
  if (!hash) {
    if (status) status.textContent = "Bookmark state failed validation.";
    return;
  }
  let link = hash;
  try {
    if (typeof location !== "undefined" && typeof location.href === "string") {
      link = location.href.split("#")[0] + hash;
    }
  } catch {
    link = hash;
  }
  if (out) out.textContent = link;
  copyToClipboard(link);
  if (status) status.textContent = "Share link ready. It restores this scenario, ttl, lane and room code on load.";
}

function protoTamperDemo() {
  const mod = proto.module;
  const record = protoAuditRecord();
  const clean = mod.exportAuditJSON(record);
  const verifyClean = mod.verifyAuditJSON(clean);
  const tampered = mod.tamperAuditJSON(clean);
  const verifyTampered = mod.verifyAuditJSON(tampered);
  const out = $("protocol-export-out");
  const status = $("protocol-export-status");
  if (out) {
    out.textContent = [
      `1. export sha256 ${record.digest}`,
      `2. verify clean export: ${verifyClean.ok ? "PASS" : "FAIL"} (${verifyClean.reason})`,
      "3. one accepted count flipped inside the JSON",
      `4. verify tampered export: ${verifyTampered.ok ? "PASS" : "FAIL"} (${verifyTampered.reason})`,
      "",
      "The digest catches the edit without any key or account."
    ].join("\n");
  }
  if (status) {
    status.textContent = verifyClean.ok && !verifyTampered.ok
      ? "Verify and tamper demo passed."
      : "Unexpected result, read the output pane.";
  }
}

function renderSelfTests() {
  const mod = proto.module;
  const list = $("selftest-list");
  const summary = $("selftest-summary");
  const tests = mod.runSelfTests();
  const passed = tests.filter((entry) => entry.ok).length;
  if (list) {
    list.replaceChildren();
    for (const entry of tests) {
      const li = document.createElement("li");
      li.dataset.ok = String(entry.ok);
      const name = document.createElement("span");
      name.textContent = entry.name;
      const detailLine = document.createElement("span");
      detailLine.className = "selftest-detail";
      detailLine.textContent = entry.detail;
      li.append(name, detailLine);
      list.appendChild(li);
    }
  }
  if (summary) summary.textContent = `${passed}/${tests.length} passing`;
}

function syncProtocolControls() {
  const scenario = $("protocol-scenario");
  if (scenario) scenario.value = proto.scenario;
  const ttl = $("protocol-ttl");
  if (ttl) ttl.value = String(proto.ttlMs);
  const ttlOut = $("protocol-ttl-out");
  if (ttlOut) ttlOut.textContent = fmtMs(proto.ttlMs);
  const lane = $("protocol-lane");
  if (lane) lane.value = proto.lane;
}

// A #rr= bookmark restores the full lab state. Anything malformed or
// hostile is refused whole: the codec never applies a partial state.
function applyHashBookmark() {
  const mod = proto.module;
  if (!mod) return false;
  let hash = "";
  try {
    hash = typeof location !== "undefined" && typeof location.hash === "string" ? location.hash : "";
  } catch {
    hash = "";
  }
  if (!hash.startsWith("#rr=")) return false;
  const decoded = mod.decodeHashState(hash);
  const status = $("protocol-export-status");
  if (!decoded.ok) {
    if (status) status.textContent = `Bookmark ignored: ${decoded.reason}.`;
    return false;
  }
  proto.scenario = decoded.state.scenario;
  proto.ttlMs = decoded.state.ttlMs;
  proto.lane = decoded.state.lane;
  sim.roomCode = decoded.state.roomCode;
  renderCodeTiles(sim.roomCode);
  resetSim();
  if (status) status.textContent = "Bookmark applied: scenario, ttl, lane and room code restored.";
  return true;
}

function wireProtocol() {
  $("protocol-scenario")?.addEventListener("change", (event) => {
    proto.scenario = event.target.value;
    syncProtocolControls();
    renderProtocolSelection();
  });
  $("protocol-ttl")?.addEventListener("input", (event) => {
    const value = Number(event.target.value);
    proto.ttlMs = Number.isFinite(value) && value > 0 ? value : HEARTBEAT_TTL_MS;
    syncProtocolControls();
    renderProtocolSuite();
  });
  $("protocol-lane")?.addEventListener("change", (event) => {
    proto.lane = event.target.value;
    renderProtocolSelection();
  });
  $("btn-protocol-rerun")?.addEventListener("click", renderProtocolSuite);
  $("btn-exp-json")?.addEventListener("click", () => protoExport("json"));
  $("btn-exp-csv")?.addEventListener("click", () => protoExport("csv"));
  $("btn-exp-md")?.addEventListener("click", () => protoExport("md"));
  $("btn-exp-link")?.addEventListener("click", protoShareLink);
  $("btn-exp-tamper")?.addEventListener("click", protoTamperDemo);
  $("btn-selftest")?.addEventListener("click", renderSelfTests);
}

async function initProtocolLab() {
  const zone = $("protocol-zone");
  if (!zone) return;
  let mod = null;
  try {
    mod = await import("./protocol-lab.js");
  } catch {
    mod = null;
  }
  if (!mod) {
    zone.hidden = true;
    return;
  }
  proto.module = mod;
  try {
    applyHashBookmark();
    syncProtocolControls();
    renderProtocolSuite();
    renderSelfTests();
    wireProtocol();
    zone.hidden = false;
  } catch (error) {
    // A broken lab must never take the rest of the page down with it.
    proto.module = null;
    zone.hidden = true;
    console.error("protocol lab failed to initialize", error);
  }
}

/* Wiring */

function wire() {
  $("btn-run").addEventListener("click", () => {
    sim.running = !sim.running;
    $("btn-run").textContent = sim.running ? "Pause" : "Run";
    updateStatus();
  });

  $("btn-reset").addEventListener("click", () => resetSim());

  $("btn-new-code").addEventListener("click", () => {
    sim.roomCode = newRoomCode();
    renderCodeTiles(sim.roomCode);
    resetSim();
  });

  $("speed").addEventListener("change", (event) => {
    sim.speed = Number(event.target.value) || 1;
  });

  const filterButtons = [
    ["filter-messages", "send"],
    ["filter-system", "system"],
    ["filter-heartbeats", "heartbeat"]
  ];
  for (const [buttonId, bucket] of filterButtons) {
    $(buttonId).addEventListener("click", () => {
      sim.filters[bucket] = !sim.filters[bucket];
      $(buttonId).setAttribute("aria-pressed", String(sim.filters[bucket]));
      applyStreamFilters();
    });
  }

  $("btn-follow").addEventListener("click", () => {
    sim.follow = !sim.follow;
    $("btn-follow").setAttribute("aria-pressed", String(sim.follow));
    if (sim.follow) streamScroll.scrollTop = streamScroll.scrollHeight;
  });

  streamScroll.addEventListener("scroll", () => {
    const distance = streamScroll.scrollHeight - streamScroll.scrollTop - streamScroll.clientHeight;
    if (sim.follow && distance > 140) {
      sim.follow = false;
      $("btn-follow").setAttribute("aria-pressed", "false");
    }
  });

  $("btn-add-step").addEventListener("click", () => {
    lab.steps.push({ op: "send", ...OP_DEFAULTS.send });
    renderLabSteps();
  });

  $("btn-step-one").addEventListener("click", () => {
    if (lab.cursor >= lab.steps.length) {
      $("lab-status").textContent = "No steps left. Add a step or load a preset.";
      return;
    }
    runLabSteps([lab.steps[lab.cursor]], "one", lab.cursor);
    lab.cursor += 1;
  });

  $("btn-run-all").addEventListener("click", () => {
    if (lab.cursor >= lab.steps.length) {
      $("lab-status").textContent = "Every step has run. Reset the lab to go again.";
      return;
    }
    runLabSteps(lab.steps.slice(lab.cursor), "all", lab.cursor);
    lab.cursor = lab.steps.length;
  });

  $("btn-lab-reset").addEventListener("click", () => {
    labReset(`${lab.steps.length} steps loaded, nothing run yet.`);
  });

  $("btn-preset-ordering").addEventListener("click", () => loadPreset("ordering"));
  $("btn-preset-eviction").addEventListener("click", () => loadPreset("eviction"));
  $("btn-preset-replay").addEventListener("click", () => loadPreset("replay"));

  validatorInput.addEventListener("input", updateValidator);
  $("btn-sweep").addEventListener("click", runSweep);
  $("btn-judge-demo")?.addEventListener("click", runJudgeDemo);

  $("btn-analytics-refresh").addEventListener("click", renderAnalytics);
  $("analytics-source").addEventListener("change", renderAnalytics);
  $("analytics-sample").addEventListener("input", renderAnalytics);
  $("analytics-sample").addEventListener("change", renderAnalytics);

  document.addEventListener("visibilitychange", () => {
    sim.lastReal = performance.now();
  });
}

/* Init */

sim.roomCode = newRoomCode();
renderCodeTiles(sim.roomCode);
buildDeviceCards();
resetSim();
labInit();
updateValidator();
wire();
renderAnalytics();
initProtocolLab();
let analyticsTick = 0;
const originalStepFrame = stepFrame;
setInterval(() => {
  originalStepFrame();
  analyticsTick += 1;
  // Refresh the live report about twice a second, and only when the live log
  // is the selected source, so a preset report stays stable while being read.
  const tickSource = $("analytics-source")?.value ?? "";
  if (analyticsTick >= 5 && !Object.prototype.hasOwnProperty.call(PRESET_SCRIPTS, tickSource)) {
    analyticsTick = 0;
    renderAnalytics();
  }
}, 100);
