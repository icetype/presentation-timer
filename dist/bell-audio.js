/* Recorded desk bell. The CC0 sample is bundled in bell-sample.js. */
(function (root, factory) {
  const sample = typeof module === 'object' && module.exports
    ? require('./bell-sample.js') : root.PresentationTimerBellSample;
  const BellAudio = factory(root, sample);
  if (typeof module === 'object' && module.exports) module.exports = BellAudio;
  root.PresentationTimerBell = BellAudio;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root, sample) {
  'use strict';

  const STRIKE_INTERVAL_SECONDS = 0.22;

  function sampleBuffer(context) {
    if (!sample || !Number.isInteger(sample.sampleRate) || sample.sampleRate < 8000
      || !Number.isInteger(sample.frameCount) || sample.frameCount < 1
      || sample.frameCount > sample.sampleRate * 10 || typeof sample.pcm16 !== 'string') {
      throw new Error('The bundled bell recording is unavailable.');
    }
    const bytes = root.atob(sample.pcm16);
    if (bytes.length !== sample.frameCount * 2) throw new Error('The bell recording is incomplete.');
    const buffer = context.createBuffer(1, sample.frameCount, sample.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let frame = 0; frame < sample.frameCount; frame += 1) {
      const word = bytes.charCodeAt(frame * 2) | (bytes.charCodeAt(frame * 2 + 1) << 8);
      channel[frame] = (word >= 0x8000 ? word - 0x10000 : word) / 32768;
    }
    return buffer;
  }

  function peakGuardCurve() {
    const curve = new Float32Array(4097);
    for (let index = 0; index < curve.length; index += 1) {
      const x = (index * 2) / (curve.length - 1) - 1;
      const magnitude = Math.abs(x);
      // Transparent below 0.9; a soft knee bounds extreme overlapping presses
      // below full scale without turning the ordinary bell attack down.
      curve[index] = magnitude <= 0.9 ? x
        : Math.sign(x) * (0.9 + 0.08 * (1 - Math.exp(-(magnitude - 0.9) / 0.08)));
    }
    return curve;
  }

  class BellAudio {
    constructor({ volume = 1, resumeTimeoutMs = 1000, onStateChange = null } = {}) {
      this.context = null;
      this.master = null;
      this.compressor = null;
      this.peakGuard = null;
      this.sampleBuffer = null;
      this.volume = 1;
      this.voices = new Set();
      this.generation = 0;
      this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;
      const timeout = Number(resumeTimeoutMs);
      this.resumeTimeoutMs = Number.isFinite(timeout) ? Math.min(5000, Math.max(1, timeout)) : 1000;
      this.setVolume(volume);
    }

    setVolume(value) {
      const number = Number(value);
      if (!Number.isFinite(number)) return this.volume;
      this.volume = Math.min(1, Math.max(0, number));
      if (this.master && this.context && this.context.state !== 'closed') {
        const now = this.context.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setTargetAtTime(this.volume, now, 0.015);
      }
      return this.volume;
    }

    _discardVoices() {
      // A suspended context also stops its clock. Disconnect old voices now
      // so their remaining strikes and decay cannot play after resuming.
      const now = this.context?.currentTime ?? 0;
      for (const voice of this.voices) {
        voice.sources.forEach(source => {
          try { source.stop(now); } catch (_) { /* Already ended or closed. */ }
        });
        voice.release();
      }
    }

    _notifyState(context) {
      // A queued event from a replaced context must not change the current UI.
      if (context !== this.context) return;
      if (context.state !== 'running') this._discardVoices();
      try { this.onStateChange?.(context.state); }
      catch (_) { /* UI observers must not interrupt audio playback. */ }
    }

    // Call directly from Start, the bell button, or a keyboard event. Creating
    // and resuming here keeps audio compatible with browser autoplay policies.
    async unlock() {
      try {
        if (!this.context || this.context.state === 'closed') {
          const AudioContext = root.AudioContext || root.webkitAudioContext;
          if (!AudioContext) return false;
          this._discardVoices();
          const context = new AudioContext({ latencyHint: 'interactive' });
          try {
            const buffer = sampleBuffer(context);
            const master = context.createGain();
            master.gain.value = this.volume;
            const compressor = context.createDynamicsCompressor();
            compressor.threshold.value = -2;
            compressor.knee.value = 2;
            compressor.ratio.value = 12;
            compressor.attack.value = 0.001;
            compressor.release.value = 0.08;
            const peakGuard = context.createWaveShaper();
            peakGuard.curve = peakGuardCurve();
            peakGuard.oversample = 'none';
            compressor.connect(peakGuard);
            peakGuard.connect(master);
            master.connect(context.destination);
            context.addEventListener('statechange', () => this._notifyState(context));
            Object.assign(this, { context, sampleBuffer: buffer, master, compressor, peakGuard });
            this._notifyState(context);
          } catch (error) {
            try { context.close()?.catch(() => {}); } catch (_) { /* Failed audio initialization. */ }
            throw error;
          }
        }
        const context = this.context;
        if (context.state === 'running') return true;
        // The statechange event may still be queued when a fresh press arrives.
        // Discard only existing voices; keep that new request's generation.
        this._discardVoices();
        let timeout;
        try {
          // A blocked AudioContext can leave resume() pending until a later
          // gesture. Do not let that gesture release an old manual strike.
          const resumed = await Promise.race([
            context.resume().then(() => true, () => false),
            new Promise(resolve => { timeout = setTimeout(() => resolve(false), this.resumeTimeoutMs); })
          ]);
          return resumed && context === this.context && context.state === 'running';
        } finally {
          clearTimeout(timeout);
        }
      } catch (_) {
        return false;
      }
    }

    async ring(count = 1, { automatic = false } = {}) {
      const generation = this.generation;
      const strikes = Math.max(1, Math.min(3, Math.floor(Number(count) || 1)));
      // Silent settings should not create/resume an audio context or report
      // an unavailable-sound error.
      if (this.volume === 0) return true;
      // Scheduled cues are time-sensitive. Only a direct user action should
      // try to unlock audio; past automatic cues must never accumulate while
      // a browser is waiting for that action.
      // This fast path intentionally contains no await. Repeated button/key
      // presses start independent sample sources in the same event turn.
      let ready = this.context?.state === 'running' && Boolean(this.sampleBuffer);
      if (!ready && !automatic) ready = await this.unlock();
      if (!ready || generation !== this.generation) return false;
      if (this.volume === 0) return true;
      try {
        const start = this.context.currentTime;
        for (let index = 0; index < strikes; index += 1) {
          this._strike(start + index * STRIKE_INTERVAL_SECONDS);
        }
        return true;
      } catch (_) {
        this.stop();
        return false;
      }
    }

    _strike(start) {
      const context = this.context;
      const output = context.createGain();
      output.gain.value = 1;
      output.connect(this.compressor);
      const source = context.createBufferSource();
      source.buffer = this.sampleBuffer;
      source.connect(output);
      const voice = { output, sources: [source], release: () => {
        source.disconnect();
        output.disconnect();
        this.voices.delete(voice);
      } };
      this.voices.add(voice);
      source.onended = voice.release;
      try { source.start(start); }
      catch (error) { voice.release(); throw error; }
    }

    stop() {
      // Also invalidate rings awaiting an AudioContext.resume() promise.
      this.generation += 1;
      if (!this.context || this.context.state === 'closed') return;
      const now = this.context.currentTime;
      for (const voice of this.voices) {
        try {
          voice.output.gain.cancelScheduledValues(now);
          voice.output.gain.setValueAtTime(voice.output.gain.value, now);
          voice.output.gain.linearRampToValueAtTime(0, now + 0.012);
          voice.sources.forEach(source => {
            try { source.stop(now + 0.015); } catch (_) { /* Already ended. */ }
          });
        } catch (_) { /* A closed or interrupted audio context is harmless. */ }
      }
    }
  }

  Object.defineProperty(BellAudio, 'STRIKE_INTERVAL_SECONDS', { value: STRIKE_INTERVAL_SECONDS });
  return BellAudio;
});
