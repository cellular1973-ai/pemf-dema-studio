"use strict";

const DEFAULT_PULSE = Object.freeze({ kind: "unipolar", duty: 25, rise: 0.5, fall: 0.5 });

function pulseTimings(drive, frequency) {
  const period = 1 / frequency;
  const slot = drive.kind === "bipolar" ? period / 2 : period;
  return { period, slot, on: slot * drive.duty / 100, rise: drive.rise / 1000, fall: drive.fall / 1000 };
}

function pulseSample(time, timing, bipolar, current) {
  const { period, slot, on, rise, fall } = timing;
  const cycle = time >= 0 && time < period ? time : ((time % period) + period) % period;
  const sign = bipolar && cycle >= slot ? -1 : 1;
  const phase = sign < 0 ? cycle - slot : cycle;
  const peak = sign * current;
  if (phase < rise) return { i: peak * phase / rise, slope: peak / rise };
  if (phase < on - fall) return { i: peak, slope: 0 };
  if (phase < on) return { i: peak * (on - phase) / fall, slope: -peak / fall };
  return { i: 0, slope: 0 };
}

function pulseComparison(drive, settings, base) {
  const timing = pulseTimings(drive, settings.frequency);
  const bipolar = drive.kind === "bipolar";
  const bGain = base.b / base.current;
  const eGain = base.e / (2 * Math.PI * base.frequency * base.current);
  const omega = 2 * Math.PI * settings.frequency;
  const current = settings.current;
  const peakSlope = current / Math.min(timing.rise, timing.fall);
  const at = (fraction) => {
    const time = fraction * timing.period;
    const pulse = pulseSample(time, timing, bipolar, current);
    const sine = { i: current * Math.sin(omega * time), slope: current * omega * Math.cos(omega * time) };
    return {
      time, pulseI: pulse.i, sineI: sine.i, pulseSlope: pulse.slope, sineSlope: sine.slope,
      pulseB: Math.abs(pulse.i) * bGain, sineB: Math.abs(sine.i) * bGain,
      pulseE: Math.abs(pulse.slope) * eGain, sineE: Math.abs(sine.slope) * eGain,
    };
  };
  // Include both sides of the finite ramps so a short edge survives plot downsampling.
  const epsilon = Math.min(timing.rise, timing.fall) * 1e-6;
  const times = Array.from({ length: 601 }, (_, i) => i * timing.period / 600);
  times.push(timing.period - epsilon);
  for (const start of bipolar ? [0, timing.slot] : [0]) {
    for (const edge of [start, start + timing.rise, start + timing.on - timing.fall, start + timing.on]) {
      for (const delta of [-epsilon, epsilon]) {
        const t = edge + delta;
        if (t > 0 && t < timing.period) times.push(t);
      }
    }
  }
  return {
    at, timing, rows: times.sort((a, b) => a - b).map((t) => at(t / timing.period)),
    peakB: current * bGain,
    peakE: peakSlope * eGain,
    sinePeakE: current * omega * eGain,
    edgeHz: 1 / (2 * Math.min(timing.rise, timing.fall)),
    ratioE: peakSlope / (current * omega),
  };
}
