/** The sockets. Everything that knows about the operating system's network is in this file. */

import dgram from 'node:dgram';
import os from 'node:os';
import { ARTNET_PORT, buildPoll } from '../protocol/artnet.ts';
import type { Packet, Protocol } from '../protocol/packet.ts';
import { DISCOVERY_UNIVERSE, groupFor, SACN_PORT } from '../protocol/sacn.ts';

const POLL = 2500;
/** Cables get plugged in after the program is started. */
const RESCAN = 5000;
/**
 * One packet can announce 512 universes, true or not. Joining all there can be
 * takes over three thousand sockets, more than many systems allow a program.
 */
const MOST_UNIVERSES = 4096;

export interface ListenOptions {
  receive(protocol: Protocol, bytes: Uint8Array, address: string): Packet;
  warn(message: string): void;
  /** sACN universes to join before anyone announces them. */
  universes: number[];
  /** Only this address, if the computer is on several networks. */
  address?: string | undefined;
  /** Ask Art-Net nodes who they are. It is the only thing this program ever sends. */
  poll: boolean;
  sacnPort?: number;
  artnetPort?: number;
}

export interface Interface {
  address: string;
  broadcast: string;
}

let networks: ReturnType<typeof os.networkInterfaces> = {};

/** IPv4 addresses other machines can reach, each with its broadcast address. */
export function interfaces(only?: string): Interface[] {
  try {
    networks = os.networkInterfaces();
  } catch {
    // The system can refuse to say. What it said last is no reason to stop recording.
  }
  const found: Interface[] = [];
  for (const list of Object.values(networks)) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || (only ? i.address !== only : i.internal)) continue;
      const mask = i.netmask.split('.').map(Number);
      const broadcast = i.address.split('.').map((part, n) => Number(part) | (~mask[n]! & 255));
      found.push({ address: i.address, broadcast: broadcast.join('.') });
    }
  }
  return found;
}

export class Ear {
  #options: ListenOptions;
  #sacn: dgram.Socket;
  #artnet: dgram.Socket;
  /**
   * Linux lets one socket join twenty groups. The extra ones here only hold
   * more memberships: the kernel lets a group through once anybody has joined
   * it, and the packets still arrive at the one socket on the sACN port.
   */
  #carriers: dgram.Socket[] = [];
  #joined = new Set<string>();
  #universes: Set<number>;
  #timers: NodeJS.Timeout[] = [];
  #refused = new Set<string>();

  constructor(options: ListenOptions) {
    this.#options = options;
    this.#universes = new Set([DISCOVERY_UNIVERSE, ...options.universes]);
    this.#sacn = this.#open('sacn');
    this.#artnet = this.#open('artnet');
  }

  async start(): Promise<void> {
    await Promise.all([
      this.#bind(this.#sacn, this.#options.sacnPort ?? SACN_PORT, 'sACN'),
      this.#bind(this.#artnet, this.#options.artnetPort ?? ARTNET_PORT, 'Art-Net'),
    ]);
    this.#artnet.setBroadcast(true);
    this.#join();
    this.#timers.push(setInterval(() => this.#join(), RESCAN));
    if (this.#options.poll) {
      this.#poll();
      this.#timers.push(setInterval(() => this.#poll(), POLL));
    }
  }

  stop(): void {
    for (const t of this.#timers) clearInterval(t);
    for (const s of [this.#sacn, this.#artnet, ...this.#carriers]) s.close();
  }

  /** How many sACN groups this is a member of, over all networks. */
  get groups(): number {
    return this.#joined.size;
  }

  #open(protocol: Protocol): dgram.Socket {
    // Other lighting software on this computer needs these ports as well.
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('message', (bytes, from) => {
      const packet = this.#options.receive(protocol, bytes, from.address);
      if (packet.kind === 'discovery') this.#announce(packet.universes);
    });
    return socket;
  }

  async #bind(socket: dgram.Socket, port: number, what: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', (error: NodeJS.ErrnoException) => {
        reject(
          error.code === 'EADDRINUSE'
            ? new Error(`Another program has the ${what} port (${port}) and doesn't share it. Close it, or run this on another computer.`)
            : error,
        );
      });
      socket.bind(port, () => resolve());
    });
    socket.removeAllListeners('error');
    socket.on('error', (error) => this.#options.warn(`${what}: ${error.message}`));
    try {
      // Forty universes that all move send a burst of packets forty times a second.
      socket.setRecvBufferSize(4 << 20);
    } catch {
      // The system allows less. It works with what it has.
    }
  }

  #announce(universes: number[]): void {
    const before = this.#universes.size;
    for (const u of universes) {
      if (u < 1 || u > 63999 || this.#universes.size >= MOST_UNIVERSES) continue;
      this.#universes.add(u);
    }
    if (this.#universes.size > before) this.#join();
  }

  #join(): void {
    for (const { address } of interfaces(this.#options.address)) {
      for (const universe of this.#universes) {
        const key = `${address} ${universe}`;
        if (this.#joined.has(key)) continue;
        if (this.#member(groupFor(universe), address)) this.#joined.add(key);
      }
    }
  }

  #member(group: string, address: string): boolean {
    for (const socket of [this.#carriers.at(-1) ?? this.#sacn, null]) {
      try {
        (socket ?? this.#carrier()).addMembership(group, address);
        return true;
      } catch (error) {
        const { code, message } = error as NodeJS.ErrnoException;
        if (code === 'EADDRINUSE') return true;
        // This socket is full. Once more, with a new one.
        if (code === 'ENOBUFS' && socket) continue;
        // A network without multicast says so for every group. Once is enough.
        const about = `${address} ${code}`;
        if (!this.#refused.has(about)) this.#options.warn(`Can't join sACN on ${address}: ${message}`);
        this.#refused.add(about);
        return false;
      }
    }
    return false;
  }

  #carrier(): dgram.Socket {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', (error) => this.#options.warn(error.message));
    // Joining a group gives it a port of its own. Nobody sends anything there.
    this.#carriers.push(socket);
    return socket;
  }

  #poll(): void {
    const poll = buildPoll();
    for (const { address, broadcast } of interfaces(this.#options.address)) {
      this.#artnet.send(poll, this.#options.artnetPort ?? ARTNET_PORT, broadcast, (error) => {
        if (error) this.#options.warn(`Can't ask for Art-Net nodes on ${address}: ${error.message}`);
      });
    }
  }
}
