/**
 * Packets this computer received and then threw away, because the program
 * didn't read them in time. Without this, a slow recorder would report a bad
 * network. Linux keeps the count per socket; elsewhere there is no way to know.
 */

import fs from 'node:fs';

export class DropCounter {
  #ports: Set<string>;
  #last: number | null;

  constructor(ports: number[]) {
    this.#ports = new Set(ports.map((p) => p.toString(16).toUpperCase().padStart(4, '0')));
    this.#last = this.#read();
  }

  /** How many more since the last time. */
  since(): number {
    const now = this.#read();
    if (now === null || this.#last === null) return 0;
    const more = Math.max(0, now - this.#last);
    this.#last = now;
    return more;
  }

  #read(): number | null {
    let table: string;
    try {
      table = fs.readFileSync('/proc/net/udp', 'utf8');
    } catch {
      return null;
    }
    return countDrops(table, this.#ports);
  }
}

export function countDrops(table: string, ports: Set<string>): number {
  let total = 0;
  for (const line of table.split('\n').slice(1)) {
    const cells = line.trim().split(/\s+/);
    const port = cells[1]?.split(':')[1];
    if (port && ports.has(port)) total += Number(cells.at(-1));
  }
  return total;
}
