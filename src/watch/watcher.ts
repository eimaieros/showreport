/**
 * Decides what is wrong.
 *
 * It never looks at a clock: every packet and every tick comes with its time.
 * That is what lets the tests run a two-hour show in under a second, and the
 * browser demo run this same file without a network.
 *
 * One rule stands above the rest: a healthy show gives an empty report. A tool
 * that cries wolf is switched off by the interval.
 */

import { ARTNET_TIMEOUT } from '../protocol/artnet.ts';
import type { LevelsPacket, NodePacket, Packet, Protocol } from '../protocol/packet.ts';
import { SACN_TIMEOUT } from '../protocol/sacn.ts';
import {
  universeKey,
  type Busy,
  type Conflict,
  type Garbage,
  type Incident,
  type Loss,
  type NodeLost,
  type Silent,
  type SourceRef,
  type Takeover,
  type UniverseKey,
  type Unwritten,
} from './incident.ts';

const TIMEOUT: Record<Protocol, number> = { sacn: SACN_TIMEOUT, artnet: ARTNET_TIMEOUT };

/** Someone trying a cable for three seconds is not a source that went missing. */
const SETTLED = 5000;

/**
 * If someone else is still sending, a source that leaves is only news when it
 * belonged there. A spare desk that was on for a minute is a visitor going
 * home, and its visit is already in the report as a conflict or a takeover.
 */
const RESIDENT = 10 * 60_000;

/** Two sources can overlap for a moment while one hands over to the other. */
const OVERLAP = 1000;

/** How long a channel has to differ before it is a disagreement and not one of them being a frame ahead. */
const DISAGREE = 500;

/** Lost packets are counted over the last ten seconds, a bucket each. */
const BUCKETS = 10;
const LOSS_RATIO = 0.01;
const LOSS_LEAST = 3;
/**
 * And it is over when this many have come through in a row, enough for the
 * least of losses to have shown. While a look stands still a sender hardly
 * sends anything, and ten quiet seconds would say nothing about the network.
 */
const LOSS_OVER = LOSS_LEAST / LOSS_RATIO;

/** Nodes are polled every 2.5 s, so this is three polls without an answer. */
const NODE_TIMEOUT = 8000;

const GARBAGE_QUIET = 60_000;
const BUSY_QUIET = 10_000;
const DISK_QUIET = 3000;

/**
 * Anyone on the network can send a packet with an invented name on it. These
 * stop a broken or unfriendly device from filling the memory of a recorder
 * that has to last the night. A stadium show is a few hundred sources.
 */
const MOST_SOURCES = 5000;
const MOST_NODES = 1000;
const MOST_STRANGERS = 50;

export interface Span {
  from: number;
  to: number | null;
}

/** One sender on one universe. */
export interface Source extends SourceRef {
  /** Counts up from 0. The recording refers to sources by this number. */
  index: number;
  universe: UniverseKey;
  protocol: Protocol;
  live: boolean;
  /** Always 512 long. Channels it never sent are 0. */
  levels: Uint8Array;
  lastAt: number;
  sequence: number | null;
  received: number;
  lost: number;
  /** Every stretch of time it was there. */
  spans: Span[];
}

export interface Node {
  address: string;
  bindIndex: number;
  name: string;
  longName: string;
  mac: string;
  outputs: number[];
  lastAt: number;
  answering: boolean;
}

/** What the recorder and the screen want to know about. */
export interface Listener {
  /** A source appeared, came back, or changed its name, address or priority. */
  source?(source: Source, at: number): void;
  levels?(source: Source, at: number): void;
  gone?(source: Source, at: number): void;
  /** Opened, changed or closed. */
  incident?(incident: Incident): void;
}

interface Tracked extends Source {
  silent: Silent | null;
  loss: Loss | null;
  /** Rings of per-second counts, and the second each one belongs to. */
  got: Uint32Array;
  missed: Uint32Array;
  second: Float64Array;
  firstMissAt: number;
  lastMissAt: number;
  /** For the loss that is open: packets received since it started. */
  gotSinceOpen: number;
  /** Packets received since the last one that went missing. */
  gotSinceMiss: number;
}

interface Universe {
  key: UniverseKey;
  sources: Tracked[];
  overlapSince: number | null;
  conflict: Conflict | null;
  takeover: Takeover | null;
  takeoverSince: number | null;
  /** For each channel, when the sources in conflict started to disagree. 0 is "they agree". */
  differSince: Float64Array;
}

const refOf = (s: SourceRef): SourceRef => ({
  device: s.device,
  name: s.name,
  address: s.address,
  priority: s.priority,
});

/**
 * When these sources came to stand together. That is when the newest of them
 * arrived, unless they had all been here a while: then one of them has just
 * changed its priority, and it starts now.
 */
function startOf(sources: Source[], at: number): number {
  const newest = Math.max(...sources.map((s) => s.spans.at(-1)!.from));
  return at - newest < OVERLAP ? newest : at;
}

/**
 * How far a sequence number moved, allowing for the counter to wrap. 1 is the
 * next packet, 2 means one is missing, 0 is the same one again and a negative
 * number is a late one.
 */
export function sequenceStep(protocol: Protocol, last: number, now: number): number {
  // sACN counts 0 to 255. Art-Net counts 1 to 255, because 0 means "not counting".
  const size = protocol === 'sacn' ? 256 : 255;
  const step = (now - last + size) % size;
  return step >= size / 2 ? step - size : step;
}

export class Watcher {
  readonly universes = new Map<UniverseKey, Universe>();
  readonly nodes = new Map<string, Node>();
  readonly incidents: Incident[] = [];
  readonly sources: Source[] = [];

  #garbage = new Map<string, Garbage>();
  #nodeIncidents = new Map<string, NodeLost>();
  #busy: Busy | null = null;
  #unwritten: Unwritten | null = null;
  #refusedAt = 0;
  #listeners: Listener[] = [];
  #nextId: number;

  /** `firstId` carries the numbering on when an evening is picked up again after a restart. */
  constructor(firstId = 1) {
    this.#nextId = firstId;
  }

  listen(listener: Listener): void {
    this.#listeners.push(listener);
  }

  /** `address` is where the packet came from. */
  packet(p: Packet, address: string, at: number): void {
    switch (p.kind) {
      case 'levels':
        return this.#levels(p, address, at);
      case 'node':
        return this.#node(p, at);
      case 'malformed':
        return this.#malformed(p.protocol, p.why, address, at);
    }
  }

  /** The operating system threw packets away because this program was not reading fast enough. */
  overrun(missed: number, at: number): void {
    if (this.#busy) {
      this.#busy.missed += missed;
      this.#busy.closedAt = at;
      this.#tell(this.#busy);
      return;
    }
    this.#busy = { ...this.#open(at), closedAt: at, kind: 'busy', missed };
    this.#add(this.#busy);
  }

  /** The disk refused the recording. It is asked again all the time, so only the first no is news: then this is true. */
  unwritten(why: string, at: number): boolean {
    this.#refusedAt = at;
    if (this.#unwritten) return false;
    this.#unwritten = { ...this.#open(at), kind: 'unwritten', why };
    this.#add(this.#unwritten);
    return true;
  }

  /** Call this a few times a second. Silence doesn't send a packet to say so. */
  tick(at: number): void {
    for (const universe of this.universes.values()) {
      for (const s of universe.sources) {
        if (s.live && at - s.lastAt > TIMEOUT[s.protocol]) this.#lose(universe, s, 'silent');
        if (s.live) this.#checkLoss(s, at);
      }
      this.#checkStanding(universe, at);
    }
    for (const [id, node] of this.nodes) {
      if (!node.answering || at - node.lastAt <= NODE_TIMEOUT) continue;
      node.answering = false;
      const incident: NodeLost = {
        ...this.#open(node.lastAt),
        kind: 'node',
        name: node.name,
        address: node.address,
        outputs: node.outputs,
      };
      this.#nodeIncidents.set(id, incident);
      this.#add(incident);
    }
    for (const [address, g] of this.#garbage) {
      if (at - g.closedAt! > GARBAGE_QUIET) this.#garbage.delete(address);
    }
    if (this.#busy && at - this.#busy.closedAt! > BUSY_QUIET) this.#busy = null;
    if (this.#unwritten && at - this.#refusedAt > DISK_QUIET) {
      this.#unwritten.closedAt = this.#refusedAt;
      this.#tell(this.#unwritten);
      this.#unwritten = null;
    }
  }

  // -- levels ---------------------------------------------------------------

  #levels(p: LevelsPacket, address: string, at: number): void {
    const key = universeKey(p.protocol, p.universe);
    let universe = this.universes.get(key);
    if (!universe) {
      if (p.goodbye || this.sources.length >= MOST_SOURCES) return;
      universe = {
        key,
        sources: [],
        overlapSince: null,
        conflict: null,
        takeover: null,
        takeoverSince: null,
        differSince: new Float64Array(512),
      };
      this.universes.set(key, universe);
    }

    // Art-Net senders have no id of their own, so the address has to do.
    const device = p.cid ?? address;
    let s = universe.sources.find((x) => x.device === device);
    if (!s) {
      // A goodbye from someone who was never here says nothing.
      if (p.goodbye || this.sources.length >= MOST_SOURCES) return;
      s = this.#newSource(p, key, device, address, at);
      universe.sources.push(s);
    }

    if (p.goodbye) {
      if (s.live) this.#lose(universe, s, 'goodbye', at);
      return;
    }

    if (s.live) {
      if (!this.#inOrder(s, p.sequence, at)) return;
    } else {
      s.live = true;
      s.spans.push({ from: at, to: null });
      s.sequence = p.sequence;
      if (s.silent) {
        s.silent.closedAt = at;
        this.#tell(s.silent);
        s.silent = null;
      }
      this.#say('source', s, at);
    }

    const name = p.name || s.name;
    if (name !== s.name || address !== s.address || p.priority !== s.priority) {
      s.name = name;
      s.address = address;
      s.priority = p.priority;
      this.#say('source', s, at);
    }

    s.lastAt = at;
    s.received++;
    if (s.loss) s.gotSinceOpen++;
    s.gotSinceMiss++;
    this.#bucket(s, at, 1, 0);

    if (this.#copyLevels(s, p.levels)) this.#say('levels', s, at);
  }

  #newSource(p: LevelsPacket, key: UniverseKey, device: string, address: string, at: number): Tracked {
    const s: Tracked = {
      index: this.sources.length,
      universe: key,
      protocol: p.protocol,
      device,
      name: p.name || this.#nodeAt(address)?.name || address,
      address,
      priority: p.priority,
      live: false,
      levels: new Uint8Array(512),
      lastAt: at,
      sequence: null,
      received: 0,
      lost: 0,
      spans: [],
      silent: null,
      loss: null,
      got: new Uint32Array(BUCKETS),
      missed: new Uint32Array(BUCKETS),
      second: new Float64Array(BUCKETS),
      firstMissAt: 0,
      lastMissAt: 0,
      gotSinceOpen: 0,
      gotSinceMiss: 0,
    };
    this.sources.push(s);
    return s;
  }

  /** False for a packet that arrived twice or late: a newer one has already been used. */
  #inOrder(s: Tracked, sequence: number | null, at: number): boolean {
    const last = s.sequence;
    if (sequence === null || last === null) {
      s.sequence = sequence;
      return true;
    }
    const step = sequenceStep(s.protocol, last, sequence);
    // The rule in E1.31 (6.7.2). Further back than 20 is a sender that started over.
    if (step <= 0 && step > -20) return false;
    s.sequence = sequence;
    if (step > 1) {
      // A sender that started over can also land ahead. Nobody sends more than
      // a hundred frames a second, so that is the most that can be missing.
      const missing = Math.min(step - 1, Math.ceil((at - s.lastAt) / 10));
      if (missing > 0) this.#miss(s, missing, at);
    }
    return true;
  }

  #copyLevels(s: Source, levels: Uint8Array): boolean {
    let changed = false;
    for (let i = 0; i < levels.length; i++) {
      if (s.levels[i] !== levels[i]) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      // A shorter frame than before leaves the rest dark.
      for (let i = levels.length; i < 512; i++) if (s.levels[i] !== 0) changed = true;
      if (!changed) return s.received === 1;
    }
    s.levels.set(levels);
    s.levels.fill(0, levels.length);
    return true;
  }

  #lose(universe: Universe, s: Tracked, how: 'silent' | 'goodbye', at = s.lastAt): void {
    s.live = false;
    s.sequence = null;
    const span = s.spans.at(-1)!;
    span.to = at;
    if (s.loss) this.#closeLoss(s);
    s.second.fill(0);
    this.#say('gone', s, at);

    if (how === 'goodbye') return;
    const other = universe.sources.find((x) => x.live);
    if (at - span.from < (other ? RESIDENT : SETTLED)) return;
    s.silent = {
      ...this.#open(at),
      kind: 'silent',
      universe: s.universe,
      source: refOf(s),
      covered: other ? other.name : null,
    };
    this.#add(s.silent);
  }

  // -- who is in charge -----------------------------------------------------

  #checkStanding(universe: Universe, at: number): void {
    const live = universe.sources.filter((s) => s.live);
    const top = Math.max(...live.map((s) => s.priority));
    const leaders = live.filter((s) => s.priority === top);
    this.#checkConflict(universe, leaders, at);
    this.#checkTakeover(universe, live, leaders, at);
  }

  #checkConflict(universe: Universe, leaders: Tracked[], at: number): void {
    if (leaders.length < 2) {
      universe.overlapSince = null;
      if (universe.conflict) {
        // It ended when the first of them left, which is a little before anyone could tell.
        const involved = new Set(universe.conflict.sources.map((s) => s.device));
        const left = universe.sources.filter((s) => involved.has(s.device) && !s.live).map((s) => s.lastAt);
        universe.conflict.closedAt = left.length > 0 ? Math.max(...left) : at;
        this.#tell(universe.conflict);
        universe.conflict = null;
        universe.differSince.fill(0);
      }
      return;
    }

    universe.overlapSince ??= startOf(leaders, at);
    if (!universe.conflict) {
      if (at - universe.overlapSince < OVERLAP) return;
      universe.conflict = {
        ...this.#open(universe.overlapSince),
        kind: 'conflict',
        universe: universe.key,
        sources: leaders.map(refOf),
        channels: 0,
      };
      this.#add(universe.conflict);
    }

    const conflict = universe.conflict;
    if (leaders.some((s) => !conflict.sources.some((x) => x.device === s.device))) {
      conflict.sources = [
        ...conflict.sources,
        ...leaders.filter((s) => !conflict.sources.some((x) => x.device === s.device)).map(refOf),
      ];
      this.#tell(conflict);
    }

    const first = leaders[0]!.levels;
    let channels = 0;
    for (let c = 0; c < 512; c++) {
      if (leaders.every((s) => s.levels[c] === first[c])) {
        universe.differSince[c] = 0;
        continue;
      }
      if (universe.differSince[c] === 0) universe.differSince[c] = at;
      if (at - universe.differSince[c]! >= DISAGREE) channels++;
    }
    if (channels > conflict.channels) {
      conflict.channels = channels;
      this.#tell(conflict);
    }
  }

  #checkTakeover(universe: Universe, live: Tracked[], leaders: Tracked[], at: number): void {
    const leader = leaders[0];
    const under = live.filter((s) => leader && s.priority < leader.priority);
    if (!leader || under.length === 0) {
      universe.takeoverSince = null;
      if (universe.takeover) {
        const { device } = universe.takeover.source;
        const s = universe.sources.find((x) => x.device === device);
        universe.takeover.closedAt = s && !s.live ? s.lastAt : at;
        this.#tell(universe.takeover);
        universe.takeover = null;
      }
      return;
    }
    // Only when it came in over someone. The other way round, a backup desk
    // starting up under the main one, changes nothing on stage.
    const over = under.find((s) => s.spans.at(-1)!.from < leader.spans.at(-1)!.from);
    if (universe.takeover || !over) return;
    universe.takeoverSince ??= startOf([leader], at);
    if (at - universe.takeoverSince < OVERLAP) return;
    universe.takeover = {
      ...this.#open(universe.takeoverSince),
      kind: 'takeover',
      universe: universe.key,
      source: refOf(leader),
      over: refOf(over),
    };
    this.#add(universe.takeover);
  }

  // -- packets that never arrived -------------------------------------------

  #bucket(s: Tracked, at: number, got: number, missed: number): void {
    const second = Math.floor(at / 1000);
    const i = second % BUCKETS;
    if (s.second[i] !== second) {
      s.second[i] = second;
      s.got[i] = 0;
      s.missed[i] = 0;
    }
    s.got[i]! += got;
    s.missed[i]! += missed;
  }

  #miss(s: Tracked, missing: number, at: number): void {
    if (at - s.lastMissAt > BUCKETS * 1000) s.firstMissAt = s.lastAt;
    s.lastMissAt = at;
    s.gotSinceMiss = 0;
    s.lost += missing;
    this.#bucket(s, at, 0, missing);
    if (s.loss) {
      s.loss.lost += missing;
      s.loss.received = s.gotSinceOpen;
    }
  }

  #checkLoss(s: Tracked, at: number): void {
    const oldest = Math.floor(at / 1000) - BUCKETS;
    let got = 0;
    let missed = 0;
    for (let i = 0; i < BUCKETS; i++) {
      if (s.second[i]! <= oldest) continue;
      got += s.got[i]!;
      missed += s.missed[i]!;
    }
    if (s.loss) {
      if (missed === 0 && s.gotSinceMiss >= LOSS_OVER) this.#closeLoss(s);
      return;
    }
    if (missed < LOSS_LEAST || missed / (missed + got) < LOSS_RATIO) return;
    s.gotSinceOpen = got;
    s.loss = {
      ...this.#open(s.firstMissAt),
      kind: 'loss',
      universe: s.universe,
      source: refOf(s),
      lost: missed,
      received: got,
    };
    this.#add(s.loss);
  }

  #closeLoss(s: Tracked): void {
    s.loss!.closedAt = s.lastMissAt;
    this.#tell(s.loss!);
    s.loss = null;
  }

  // -- nodes and strangers --------------------------------------------------

  #node(p: NodePacket, at: number): void {
    const id = `${p.address}/${p.bindIndex}`;
    const known = this.nodes.get(id);
    if (!known && this.nodes.size >= MOST_NODES) return;
    const node: Node = {
      address: p.address,
      bindIndex: p.bindIndex,
      name: p.shortName || p.longName || p.address,
      longName: p.longName,
      mac: p.mac,
      outputs: p.outputs,
      lastAt: at,
      answering: true,
    };
    this.nodes.set(id, node);
    // Art-Net levels come without a name, but a controller that answers polls
    // has said there what it is called.
    if (!known || known.name !== node.name) {
      for (const s of this.sources) {
        if (s.protocol !== 'artnet' || s.address !== p.address || s.name === node.name) continue;
        s.name = node.name;
        if (s.live) this.#say('source', s, at);
      }
    }
    const lost = this.#nodeIncidents.get(id);
    if (known && !known.answering && lost) {
      lost.closedAt = at;
      this.#nodeIncidents.delete(id);
      this.#tell(lost);
    }
  }

  #nodeAt(address: string): Node | undefined {
    for (const node of this.nodes.values()) if (node.address === address) return node;
    return undefined;
  }

  #malformed(protocol: Protocol, why: string, address: string, at: number): void {
    const known = this.#garbage.get(address);
    if (known) {
      known.count++;
      known.closedAt = at;
      // Once is news. After that the count is enough, and it can wait.
      if (known.count % 100 === 0) this.#tell(known);
      return;
    }
    if (this.#garbage.size >= MOST_STRANGERS) return;
    const incident: Garbage = {
      ...this.#open(at),
      closedAt: at,
      kind: 'garbage',
      address,
      protocol,
      why,
      count: 1,
    };
    this.#garbage.set(address, incident);
    this.#add(incident);
  }

  // -- telling the others ---------------------------------------------------

  #open(at: number): { id: number; openedAt: number; closedAt: number | null } {
    return { id: this.#nextId++, openedAt: at, closedAt: null };
  }

  #add(incident: Incident): void {
    this.incidents.push(incident);
    this.#tell(incident);
  }

  #tell(incident: Incident): void {
    for (const l of this.#listeners) l.incident?.(incident);
  }

  #say(what: 'source' | 'levels' | 'gone', s: Source, at: number): void {
    for (const l of this.#listeners) l[what]?.(s, at);
  }
}
