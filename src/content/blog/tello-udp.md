---
title: "Why my Tello flew on one laptop and not another"
summary: A drone that connected but never flew on a university laptop, and what replacing djitellopy with my own UDP client taught me about the Tello's protocol.
date: 2026-10-12
tags: [Drones, Python, Networking]
draft: true
---

I build the software for a high-school drone competition. Students program a
DJI Tello, either with Scratch-style blocks or in Python, and the program flies
it around a cage looking for targets with the camera. Under the hood it is a
Python server that talks to the drone, decodes its video and runs the vision.

For the first few months that server used [djitellopy](https://github.com/damiafuentes/DJITelloPy),
the usual Python library for the Tello. It worked on my laptop, but schools
run their own managed machines, so I borrowed a laptop from my university to
see what students would actually get.

On that laptop the app seemed to connect, but nothing ever flew. A djitellopy
script in a Jupyter notebook failed the same way. But a twenty-line script I
had written earlier, one UDP socket that sends a command and reads the reply,
flew the drone fine.

My own laptop had a different problem. It flew, but kept printing
`error Not joystick`, and every so often a command would get the answer meant
for the one before it.

Both turned out to come from how the Tello talks, and fixing them properly
meant writing my own client. Along the way the drone showed me three more
things that no guide I had read mentions.

## How a Tello talks

Everything is UDP, on three ports:

| Port on the laptop | What arrives        | Asked for?                          |
| ------------------ | ------------------- | ----------------------------------- |
| whichever sent it  | replies to commands | yes, it answers what we sent        |
| 8890               | telemetry ("state") | no, pushed about ten times a second |
| 11111              | H.264 video         | no, pushed once `streamon` is sent  |

You send `command` to `192.168.10.1:8889` to enter SDK mode, then plain text
like `takeoff`, `forward 50` or `battery?`. The drone answers `ok`, a value, or
`error ...`.

The column that matters is the last one.

## Problem 1: the firewall only lets replies in

A firewall like Windows Defender Firewall is stateful. When a program sends a
datagram, the firewall remembers the pair of addresses, and lets traffic coming
back from that address in as a reply. Anything that arrives unasked needs an
explicit allow rule.

Command replies are replies, so they always get through. Telemetry and video
arrive unasked. On a laptop joined to the Tello's own Wi-Fi, Windows files that
network as **Public**, and a managed university laptop does not even show the
"allow this app" prompt. So both streams are dropped in silence.

djitellopy's `connect()` waits up to a second for a telemetry packet and gives
up if none comes. On the university laptop none ever did, so the library never
connected, the app's watchdog retried forever, and every Run was refused as
"not connected". My little script worked because it only ever read replies.

It took me a while to see why my own laptop behaved differently. It has Bitdefender
installed, which registers itself as the firewall, so Windows' own rules were
not being enforced at all. **My machine could not reproduce the bug, because it
was not running the firewall the bug was about.**

The fix is a rule I wrote at the top of the new client: only ever wait for
replies. It never listens on 8890. The battery level, which djitellopy read out
of telemetry, is asked for with `battery?` instead.

## Problem 2: `Not joystick` and the off-by-one reply

A Tello answers a manoeuvre when it has *finished* it, not when it starts. If
another command arrives while it is still busy, it answers `error Not joystick`.

djitellopy waits a flat 7 seconds for a reply, and if none comes, sends the
command again, up to three times. A healthy 360° turn takes 6.6 s on a Tello
EDU, so it only just fits. Anything slower goes wrong like this:

1. `cw 360` is sent. After 7 s with no reply, it is sent again.
2. The drone, still turning, answers the second copy with `error Not joystick`.
3. The turn finishes and the drone answers the first copy with `ok`.
4. That `ok` sits in the queue, and the *next* command reads it as its own reply.

From then on every command reads its predecessor's answer. And if a reply is
simply lost on the Wi-Fi, the re-send means the move is flown twice.

Retrying is only safe for something idempotent. `command` is: entering SDK
mode twice does no harm. `forward 200` is not. So the new client:

- sends every manoeuvre **exactly once**;
- sizes the wait to the manoeuvre instead of using a flat timeout;
- drops any datagram that arrives when no command is waiting for one, so a late
  `ok` can never be handed to the wrong command;
- retries only the `command` handshake.

```python
def timeout_for(command: str) -> float:
    verb, _, arg = command.partition(" ")
    amount = abs(float(arg)) if arg else 0.0
    if verb in ("forward", "back", "left", "right", "up", "down"):
        return max(17.0, 7.0 + amount / 20.0)  # assume a slow 20 cm/s
    if verb in ("cw", "ccw"):
        return max(17.0, 7.0 + amount / 30.0)  # and 30 degrees/s
    ...
```

The 17-second floor came from the hardware. When a move is physically blocked,
the Tello gives up on its own and answers `error Run timeout`. I measured that
at 15.1 s, on a turn held back by a loose cage guard. Waiting a little longer
than that means the student hears the drone's own explanation, rather than a
silence that looks like a lost connection.

## Problem 3: the drone remembers who it was talking to

My first version bound the command socket to a random port each time it
connected. It seemed like a good idea. Port 8889 is also what djitellopy uses,
so a forgotten notebook kernel could be holding it.

The first real flight went well. The second connection got no reply at all,
and neither did any after it, until I rebooted the drone.

**A Tello keeps answering whichever port first sent it `command`, until it is
turned off.** A random port per connection meant every reconnect, or simply
restarting the program, needed a reboot.

So the client now always sends from 8889, and if another program holds that
port it says so in plain words. This had an unexpected upside. In the next test
I ran four connections in a row, the third from a different port: the results
were ok, ok, **no reply**, ok. A second program on the same laptop cannot take
over a drone mid-flight.

## Problem 4: `streamoff` cannot be undone

Video worked on the first connection of a session and never on the second. The
drone answered `streamon` with `ok`, telemetry kept arriving, but no video came.

There were two suspects: the `streamoff` my code sent when disconnecting, or
the fact that I closed and reopened my video socket. I tested each one on its
own:

| Between connections                  | Video on the second? |
| ------------------------------------ | -------------------- |
| close the socket, send `streamoff`   | no                   |
| keep the socket, send `streamoff`    | no                   |
| close the socket, no `streamoff`     | yes                  |

**Once a Tello has been told `streamoff`, a later `streamon` says `ok` and sends
nothing, until the drone is restarted.** The client no longer sends
`streamoff` at all. And because another program might have, the "no video"
message tells the user to restart the drone first, before suspecting anything
else.

## Problem 5: getting video through the firewall

Control now worked on any laptop. Video was still pushed unasked to port 11111,
so a locked-down firewall still dropped it, and the vision blocks are the
point of the competition.

The no-administrator answer is a UDP hole-punch, the trick games and video
calls use. If the laptop *sends* something from port 11111 to the address the
video comes from, the firewall records that flow, and the stream that follows
counts as the reply.

That needs the drone's video source port, which no documentation I found gives.
So I logged where the datagrams came from: `192.168.10.1:62512` every time
except once, when it was `62513`. The reader punches both.

There was a catch. The punch only works if it leaves from the same socket the
video arrives on. The old reader handed the URL `udp://@:11111` to FFmpeg,
which opened its own socket where I could not reach it. So the new reader binds
11111 itself and feeds the raw datagrams to a PyAV decoder:

```python
codec = av.CodecContext.create("h264", "r")
while not stopping.is_set():
    if nothing_received_for(1.0):
        for port in (62512, 62513):
            sock.sendto(b"\0", ("192.168.10.1", port))  # the punch
    try:
        data, _ = sock.recvfrom(2048)
    except TimeoutError:
        continue  # come back and check whether to stop
    for packet in codec.parse(data):
        for frame in codec.decode(packet):
            latest = frame.to_ndarray(format="bgr24")
```

The Tello sends raw H.264 cut into datagrams of about 1460 bytes with no
framing of its own, so the parser finds the frame boundaries.

This also fixed a crash I had been unable to explain. When the old reader shut
down, it freed FFmpeg's context on one thread while another thread was still
blocked reading from it, and the process died with no Python traceback at all.
Now only one thread ever touches the socket or the decoder, every read times
out, and shutting down just sets a flag and waits.

I tested the punch on a Linux laptop with `ufw` blocking inbound traffic:

| Firewall | Commands | Video without punch | Video with punch |
| -------- | -------- | ------------------- | ---------------- |
| off      | ok       | arrives             | arrives          |
| on       | ok       | nothing             | full stream      |

With the firewall on, the whole app connected, showed video and flew, with no
rule added.

## What is still open

I have not yet confirmed the punch against Windows Defender Firewall itself.
My own laptop cannot test it, because its third-party firewall gets in the
way, so the next check is the new build on a university laptop again. It is also stateful
for UDP, so I expect the same result, but expecting is not testing. Until then
the README keeps the one-line rule an IT department can push to managed
laptops, which allows UDP 11111 inbound and nothing else.

The installer deliberately does not add that rule. It installs without
administrator rights, and an in-app update must never raise a permission
prompt in the middle of a lesson.

## What I took away

- **A test machine can be wrong in a way that hides the bug.** Mine flew
  because a third-party firewall had quietly switched off the one that was
  causing the problem.
- **A fake drone on loopback found the protocol bugs, but not the facts.** It
  reproduced the off-by-one replies in minutes. The port the drone pins, the
  effect of `streamoff` and the video source port only came from flying the
  real thing and logging what it did.
- **Retries are only safe for idempotent commands.** A library that re-sends
  `forward 200` after a timeout has made a guess about the network, and the
  drone pays for it when the guess is wrong.
- **Test on the machines your users actually have.** Borrowing one university
  laptop found a bug that months on my own machine never would have.
- **The smallest working example was the best clue.** My twenty-line script,
  one socket that only read replies, already contained the answer to the first
  problem. I just had not asked why it worked when the library did not.
