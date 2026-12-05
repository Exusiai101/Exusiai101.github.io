---
title: "Pre-decoding my GIFs did not fix the stutter"
summary: Animated backgrounds on a round ESP32-S3 display stayed below 10 fps through a faster decoder and a frame cache. Rereading the code shows how much work neither of them touched.
date: 2026-12-05
tags: [ESP32, LVGL, Embedded]
draft: true
---

In March I spent an evening building firmware for a smart knob: a round
480×480 touch display with a rotary encoder, driven by an ESP32-S3 with 8 MB of
PSRAM, using LVGL 8.4. One screen showed the clock and the weather over a
background picture, and I wanted that picture to be an animated GIF.

It stayed below 10 frames a second. I tried to make it faster, gave up, and
shipped still images. I have since gone back through the code to find out why.

> **TODO:** say which build the "below 10 fps" is from, and add a photo or video.

I worked with Claude that evening. The frame cache described below, from its
design note to most of its code, was written with it.

## Attempt 1: a faster decoder

LVGL's GIF widget decodes each frame as it is shown: read the file, undo the LZW
compression, convert palette colours to the screen's RGB565, then draw.

I patched the decoder in two places. It now converted the palette to RGB565 once,
into a lookup table, instead of once per pixel. It also read the file through a
512-byte buffer instead of making many tiny filesystem calls. In the same round I
made LVGL's draw buffers three times taller.

It was still choppy.

## Attempt 2: decode everything in advance

The next idea was to take decoding out of the animation completely. At boot,
every GIF was decoded into raw RGB565 frames in PSRAM, and a timer stepped
through them.

Full-size frames would not fit, so there were two sizes:

| Cache    | What it held                     | Size per frame | Memory  |
| -------- | -------------------------------- | -------------- | ------- |
| fallback | all 7 GIFs, up to 15 frames each | 120×120        | ~3.0 MB |
| active   | the GIF on screen, decoded later | 240×240        | ~1.7 MB |

The small version appeared immediately. A background task on the second core
decoded the larger one and swapped it in when it was ready.

It was still choppy. A few hours later I replaced the GIFs with PNGs.

## What neither attempt touched

Both attempts made it cheaper to _get_ a frame. Neither made it cheaper to _draw_
one. Every new background frame meant redrawing the whole screen, about 230,000
pixels, and on each pass the CPU had to:

1. **Scale the picture up in software**, with antialiasing, which LVGL turns on
   by default for 16-bit colour. The cached frames were enlarged two or four
   times.
2. **Blend a translucent black layer over all of it.** I had put a 40% overlay
   on top of the background so the text stayed readable.
3. **Clip to a circle.** The screen object had a circular radius and corner
   clipping turned on. The glass is already round, so nobody could see the
   corners being removed.

The frame cache removed the decoding and left all three in place.

I have not timed any of these, so I cannot say how the 100 ms or more per frame
was divided between them. This is what the code asks the chip to do, not a
profile.

> **TODO:** measure on the device. Turn off one thing at a time (full-size frames
> so no scaling, darkening baked into the frames, no corner clipping) and record
> the frame rate after each.

## The bug the cache added

The cached version also drew the picture wrongly. The image widget was given the
size of the screen, but its source was a much smaller frame:

```cpp
lv_obj_set_size(state.imgWidget, SCREEN_WIDTH, SCREEN_HEIGHT);  // 480x480
// ...
lv_img_set_src(state.imgWidget, &state.imgDsc);                 // 120x120 or 240x240
lv_img_set_zoom(state.imgWidget, zoom);
```

An LVGL image widget that is larger than its source repeats the source to fill
itself, and zoom then scales each copy. Working through `lv_img.c`, the screen
ends up showing pieces of neighbouring copies: seams through the middle at
240×240, and 120 pixels in from the left and top at 120×120.

I had already met this. Less than half an hour before the cache replaced the GIF
widget, I had committed a fix for the same tiling. The rewrite brought the line
back.

> **TODO:** check the seam positions against the video.

## Other things I found on rereading

I found these by reading, and have not reproduced them on the device.

- **My palette lookup table can go stale.** It is rebuilt only when the pointer
  to the palette changes. A GIF frame may carry its own local palette, and every
  local palette is loaded into the same place, so the pointer stays the same
  while the colours change.
- **A lock that did not lock.** The main loop called `lvgl_port_lock(0)` and
  ignored the result. A timeout of zero gives up at once if the drawing task
  holds the lock, and the code carried on regardless.
- **Frames freed while possibly in use.** The background task released the old
  frames as soon as it had swapped in new ones, while the image on screen could
  still be pointing at them.

## What I took away

- **Measure before choosing what to speed up.** LVGL has a frame-rate monitor,
  and I had enabled it. It sits in the bottom-right corner by default, which on a
  round screen is outside the glass.
- **Follow a frame all the way to the screen.** I looked hard at where frames
  came from and hardly at what happened to them afterwards.
- **A detailed plan is not evidence.** The cache had a design note with a memory
  budget and a task list. None of it contained a timing, and even the budget was
  added up wrong: it said 4.1 MB where its own numbers give about 4.75 MB.
- **Write down the bugs you fix.** A fix that lives only in one line of code is
  easy to lose in the next rewrite.
