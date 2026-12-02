/* Synthesized handbell. No audio files, network requests, or dependencies. */
(function (root, factory) {
  const BellAudio = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = BellAudio;
  root.PresentationTimerBell = BellAudio;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  class BellAudio {
    constructor({ volume = 0.65, resumeTimeoutMs = 1000 } = {}) {
      this.context = null;
      this.master = null;
      this.compressor = null;
      this.volume = 0.65;
      this.voices = new Set();
      this.generation = 0;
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

    // Call directly from Start, the bell button, or a keyboard event. Creating
    // and resuming here keeps audio compatible with browser autoplay policies.
    async unlock() {
      try {
        if (!this.context || this.context.state === 'closed') {
          const AudioContext = root.AudioContext || root.webkitAudioContext;
          if (!AudioContext) return false;
          this.context = new AudioContext({ latencyHint: 'interactive' });
          this.master = this.context.createGain();
          this.master.gain.value = this.volume;
          this.compressor = this.context.createDynamicsCompressor();
          this.compressor.threshold.value = -14;
          this.compressor.knee.value = 16;
          this.compressor.ratio.value = 5;
          this.compressor.attack.value = 0.002;
          this.compressor.release.value = 0.13;
          this.compressor.connect(this.master);
          this.master.connect(this.context.destination);
        }
        const context = this.context;
        if (context.state === 'running') return true;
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
      const ready = automatic ? this.context?.state === 'running' : await this.unlock();
      if (!ready || generation !== this.generation) return false;
      if (this.volume === 0) return true;
      try {
        const start = this.context.currentTime + 0.008;
        for (let index = 0; index < strikes; index += 1) {
          this._strike(start + index * 0.8);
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
      const voice = { output, sources: [], gains: [], finished: 0 };
      this.voices.add(voice);

      // Unequal modal ratios and faster decay of the higher partials provide
      // the metallic attack and rounded tail of a small physical desk bell.
      const partials = [
        [0.5, 0.045, 1.35],
        [1, 0.29, 1.65],
        [1.49, 0.075, 1.14],
        [2.71, 0.105, 0.9],
        [4.06, 0.045, 0.6],
        [5.43, 0.025, 0.42]
      ];
      const finishSource = () => {
        voice.finished += 1;
        if (voice.finished !== voice.sources.length) return;
        voice.sources.forEach(source => source.disconnect());
        voice.gains.forEach(gain => gain.disconnect());
        output.disconnect();
        this.voices.delete(voice);
      };

      for (const [ratio, amplitude, decay] of partials) {
        const source = context.createOscillator();
        const envelope = context.createGain();
        source.type = 'sine';
        source.frequency.setValueAtTime(880 * ratio, start);
        envelope.gain.setValueAtTime(0.00001, start);
        envelope.gain.exponentialRampToValueAtTime(amplitude, start + 0.003);
        envelope.gain.exponentialRampToValueAtTime(0.00001, start + decay);
        source.connect(envelope);
        envelope.connect(output);
        source.onended = finishSource;
        voice.sources.push(source);
        voice.gains.push(envelope);
        source.start(start);
        source.stop(start + decay + 0.02);
      }

      // A quiet, short high-frequency impact gives each rapid manual press a
      // distinct attack, even while earlier bells are still ringing.
      const transientLength = Math.ceil(context.sampleRate * 0.018);
      const transientBuffer = context.createBuffer(1, transientLength, context.sampleRate);
      const data = transientBuffer.getChannelData(0);
      for (let sample = 0; sample < data.length; sample += 1) {
        data[sample] = (Math.random() * 2 - 1) * Math.exp(-sample / (context.sampleRate * 0.003));
      }
      const transient = context.createBufferSource();
      const transientGain = context.createGain();
      transient.buffer = transientBuffer;
      transientGain.gain.value = 0.045;
      transient.connect(transientGain);
      transientGain.connect(output);
      transient.onended = finishSource;
      voice.sources.push(transient);
      voice.gains.push(transientGain);
      transient.start(start);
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

  return BellAudio;
});
