# showreport

[![CI](https://github.com/eimaieros/showreport/actions/workflows/ci.yml/badge.svg)](https://github.com/eimaieros/showreport/actions/workflows/ci.yml)
![No dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A flight recorder for stage-lighting networks.** It listens to sACN and
Art-Net all night and writes down what went wrong, and when, in plain words.

[![The report of an evening being written, and the levels at one of its moments](.github/preview.webp)](https://rodrigofigueiredo.dev/showreport/)

```text
19:34:11  FOH desk (10.0.0.10) stopped sending sACN universes 1 to 6 for 7.8 s.
          Nothing else was sending.
          Check the power and the network cable of the sender, and the switch it is on.

19:39:40  FOH desk (10.0.0.10) and Spare desk (10.0.0.11) both sent sACN universe 3
          for 48 s, at the same priority (100). They disagreed on up to 256 channels,
          so lights may have jumped between the two.
          Turn off the output of the one that should not be there, or give it a lower priority.
```

[**See it play an evening in your browser**](https://rodrigofigueiredo.dev/showreport/)

## Why this exists

A lighting desk tells the lamps what to do forty times a second, over an
ordinary network, in packets that nobody confirms. When some of them get lost,
a light flickers in the second act. By the time anyone opens a laptop it is
over, and the next day there is nothing to look at.

There are good tools that show what a lighting network is doing now. This one
is for afterwards. It keeps every level of every channel, so you can go back to
19:34:11 and look, and it reads the whole evening for you and writes the page
you would want to find in your mail the next morning.

If you know your patch and need the names of the lamps that went dark, look at
[Lighting Watchdog](https://squaresmile.de/lighting-watchdog) too. It logs
dropouts on macOS and Windows, by fixture. This one speaks of universes and
channels.

## Run it

It needs [Node](https://nodejs.org) 22.18 or later.

```bash
npx github:eimaieros/showreport           # listen, record, and show the report
npx github:eimaieros/showreport --demo    # the pretend evening, without a network
npx github:eimaieros/showreport report    # print the report of the last evening
```

Plug the computer into the lighting network with a cable, and open the address
it prints on any phone.

Many lighting networks aren't online. For one of those, take `showreport.mjs`
along, from the [latest release](https://github.com/eimaieros/showreport/releases/latest).
The program, the page and all they need are in that one file:
`node showreport.mjs`. GitHub signs which commit it was built from, and
`gh attestation verify showreport.mjs --repo eimaieros/showreport` checks that.

| Option | | Default |
|---|---|---|
| `--folder` | Where the recording is kept | `./showreport-data` |
| `--port` | Where the page is served | `8080` |
| `--universes` | sACN universes to join from the start, like `1-64,101`. Others are joined when a desk announces them | `1-32` |
| `--address` | Listen on one network only, if the computer is on several | all of them |
| `--keep` | Hours after which a recording is deleted | `72` |
| `--most` | The most disk space to use, in GB | `10` |
| `--no-poll` | Don't ask Art-Net nodes who they are | |

## What it notices

| | When it is in the report |
|---|---|
| **A sender that stops** without saying goodbye | After the time its protocol allows. The time in the report is that of the last packet, not of when it was noticed |
| **Two senders on one universe** with the same priority | After a second, with the number of channels they disagreed on |
| **A sender that takes over** with a higher priority | As something to know: it is often on purpose |
| **Packets that don't arrive** | From 1% over ten seconds, counted from their sequence numbers |
| **An Art-Net node that stops answering** | After three questions without an answer, with the universes it feeds |
| **Something on the lighting port that isn't lighting** | Once, with a count |
| **Itself** | When it was off, when the computer was too busy to keep up, or when the disk was full |

## Decisions worth defending

### A healthy show gives an empty report

A tool that cries wolf is switched off by the interval, so most of the work went
into what is *not* reported. A sender that is quiet because nothing moves. A
spare desk half a frame behind the main one. Someone trying a cable for three
seconds. A handover between two desks that overlaps for half a second. The end
of the night, when everything is switched off one after the other and looks
exactly like a disaster: for ten minutes it is reported as one, and after that
as the end of the evening.

One switch that restarts takes six universes with it. That is one thing that
happened, so it is one line.

### It only listens

It never sends a level, and the page has nothing on it that changes anything.
The one packet it sends is the question Art-Net nodes are made to answer, every
two and a half seconds, and `--no-poll` turns that off.

### A crash costs a quarter of a second

The recording is a file that is only ever added to: records with a length and a
checksum, handed to the operating system four times a second and forced onto the
disk every two. A power cut can damage the last record and nothing before it.
There is a test that cuts a recording at every single byte, and one that kills
the program in the middle of a show and starts it again. The new run listens at
once, reads what the old one left on another thread, and goes on with the same
evening, with the time in between marked as unknown.

A disk that fills up costs nothing, if there is room again before the 64 MB it
can hold on to are full as well. The report says when that was.

### Looking back doesn't get in the way

Going to a moment means unpacking a file and reading up to it. While a program
does that it isn't listening, and it would lose packets and then report them as
lost by the network. So the past is read on a thread of its own.

And in case the computer still can't keep up, it asks the operating system how
many packets were thrown away before they were read (on Linux, where there is
an answer), and says that some of the loss is its own.

### It shares the network with the lights

A phone gets the whole story again whenever something happens. After eight hours
with a bad cable that story is 1.7 MB, and ten phones could take 285 Mbit/s of
the very network it is there to watch. So it travels packed, and the longer it
is, the less often: 4 Mbit/s, for the same ten.

### The part that decides never looks at a clock

Every packet comes with its time. That is why a test can run an hour of show in
three seconds, why every test gives the same answer every time, and why the page
on the web isn't a mock-up: it is the recorder, in a web worker, fed by a
pretend rig that sends the same bytes a desk would.

## Numbers

On a two-core cloud machine (Xeon, 2.1 GHz), for twenty seconds, with the sender
on the same machine and ten people jumping to random moments of the recording
all the while:

| Universes | Packets a second | Missing | Half of the jumps within |
|---:|---:|---:|---:|
| 64 | 2,154 | 0 | 57 ms |
| 256 | 8,614 | 0 | 136 ms |
| 1,024 | 34,458 | 0 | 239 ms |
| 2,048 | 68,915 | 399,339 | 318 ms |

At 2,048 universes that machine can't keep up. All 399,339 were packets the
computer itself threw away, and the recorder counted every one of them.

An evening takes about 70 MB an hour with nine busy universes, and 400 MB with
sixty-four.

## What I haven't done

- **It hasn't been on a real rig yet.** I don't have a desk. The senders in the
  tests are my own and two other open-source libraries (`sacn` and
  `stupidArtnet`, both Python), over real sockets. If you try it on a real
  network I would very much like to know what it got wrong.
- **Priorities per channel** (the ETC extension of sACN) are not read. Two desks
  that share a universe that way will be reported as a conflict.
- **Nodes that merge two senders on purpose** can't be told apart from two
  senders that shouldn't both be there. The report says what was sent. What the
  lights did with it depends on the node.
- **sACN over IPv6**, synchronisation packets and RDM are left alone.
- On Windows and macOS there is no way to ask how many packets the computer
  itself dropped, so there the report can't say so.

## How it is put together

```text
src/protocol/   reads and builds sACN (ANSI E1.31) and Art-Net 4 packets
src/watch/      decides what is wrong
src/record/     writes the evening down, and goes back to any moment
src/net/        the sockets
src/sim/        the pretend rig
src/report.ts   the sentences
web/            the page (React), for the recorder and for the demo
```

TypeScript that Node runs as it is: `npm ci`, then `npm run dev`.

```bash
npm test          # with real sockets and a real crash
npm run check     # types
npm run e2e       # the finished file, in a real browser
npm run bench     # the numbers above, on your computer
```

## Credits

Art-Net™ Designed by and Copyright Artistic Licence Engineering Ltd.

The typeface is [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/),
made by the Braille Institute for people who have trouble reading. Backstage in
the dark, that is everybody.

MIT © Rodrigo Figueiredo
