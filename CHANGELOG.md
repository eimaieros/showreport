# Changelog

## 0.1.1 (2026-12-23)

- One stretch of lost packets could be reported as two, when the look stood still in the middle of it. A desk that hardly sends anything can't show that the network got better, so it is now over when 300 packets in a row have arrived. The evening that `--demo` plays had it: it has four problems, and the report said five.

## 0.1.0 (2026-12-23)

The first one.

- Listens to sACN (ANSI E1.31) and Art-Net 4, and keeps every level of every channel, for as long and on as much disk as you allow.
- Writes down, in plain words, what went wrong and when: a sender that stops, two senders on one universe, a sender that takes over, packets that don't arrive, an Art-Net node that stops answering. Also when it was itself off, or too busy to keep up.
- A page for any phone on the network, with the report as it is written, the levels of a universe now, and what they were at any second of the evening.
- Goes on with the same evening after a crash, and loses a quarter of a second.
- `showreport report` prints the last evening, and `--demo` plays one that goes wrong on purpose.

It is one file, `showreport.mjs`, and needs Node 22.18 or later: `node showreport.mjs`.

It hasn't been on a real rig yet. If you try it on one, please [tell me what it got wrong](https://github.com/eimaieros/showreport/issues).
