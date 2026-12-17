import { expect, test } from "vitest";
import { mixInto, pitchAt, synthSounds, voicesBetween, type AudioSettings } from "../src/audio/sounds";
import { EventType } from "../src/core/types";
import { EventLog } from "../src/sim/EventLog";

const settings: AudioSettings = { enabled: true, master: 0.7, traps: 0.9, impacts: 0.6, slowmoPitch: true, maxVoicesPerFrame: 18 };

test("each event is heard once, at its own time, whatever the frame rate", () => {
  const ev = new EventLog();
  const times = [0.1, 0.1234, 0.5, 0.777];
  for (const t of times) ev.push(EventType.TRAP_FIRE, t, 0);
  ev.push(EventType.ACTIVATION, 0.8, 0); // silent
  for (const fps of [24, 60, 120]) {
    const heard: number[] = [];
    for (let i = 0; i < fps; i++)
      for (const v of voicesBetween(ev, i / fps, (i + 1) / fps, 1 / fps, settings, 60 / fps)) heard.push(i / fps + v.delay);
    expect(heard).toHaveLength(times.length);
    heard.forEach((t, k) => expect(t).toBeCloseTo(times[k]!, 6));
  }
});

test("the voice budget keeps the loudest events", () => {
  const ev = new EventLog();
  for (let i = 0; i < 100; i++) ev.push(EventType.BALL_BALL, 0.001 + i * 1e-5, 0, 1, -1, 0, 0, 0, i / 40);
  const voices = voicesBetween(ev, 0, 1 / 60, 1 / 60, settings);
  expect(voices).toHaveLength(settings.maxVoicesPerFrame);
  expect(Math.min(...voices.map((v) => v.gain))).toBeGreaterThan(0);
});

test("samples are mixed in place, panned and clipped to the track", () => {
  const snap = synthSounds(48000).get("snap")![0]!;
  const l = new Float32Array(48000), r = new Float32Array(48000);
  mixInto(l, r, snap, 1000, 1, 1, -1);
  expect(l.findIndex((v) => v !== 0)).toBeGreaterThanOrEqual(1000);
  expect(l.findIndex((v) => v !== 0)).toBeLessThan(1010);
  expect(Math.max(...l)).toBeGreaterThan(0.3);
  expect(Math.max(...r.map(Math.abs))).toBeLessThan(1e-6);
  expect(() => mixInto(l, r, snap, 47990, 0.5, 1, 0)).not.toThrow();
  expect([...l, ...r].every(Number.isFinite)).toBe(true);
});

test("slow motion lowers the pitch, never below a quarter", () => {
  expect(pitchAt(1, settings)).toBe(1);
  expect(pitchAt(0.1, settings)).toBeLessThan(0.6);
  expect(pitchAt(0.1, { ...settings, slowmoPitch: false })).toBe(1);
});
