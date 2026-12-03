/* Playback, metering and recording on top of the Web Audio API. */
(function (root) {
  'use strict';

  class Engine {
    constructor() {
      this.ctx = null; this.src = null; this.playing = false;
      this.region = null; this.startedAt = 0; this.loop = false;
      this.volume = 1; this.onEnded = null; this._bufKey = null; this._buf = null;
      this.rec = null;
    }

    ensure() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return this.ctx; }
      const Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) throw new Error('Web Audio is not supported in this browser.');
      const ctx = this.ctx = new Ctx({ latencyHint: 'interactive' });
      this.master = ctx.createGain(); this.master.gain.value = this.volume;
      this.split = ctx.createChannelSplitter(2);
      this.anL = ctx.createAnalyser(); this.anR = ctx.createAnalyser();
      this.spec = ctx.createAnalyser(); this.spec.fftSize = 4096; this.spec.smoothingTimeConstant = 0.8;
      for (const a of [this.anL, this.anR]) { a.fftSize = 1024; a.smoothingTimeConstant = 0; }
      this.master.connect(ctx.destination);
      this.master.connect(this.split); this.split.connect(this.anL, 0); this.split.connect(this.anR, 1);
      this.master.connect(this.spec);
      this._tdL = new Float32Array(this.anL.fftSize); this._tdR = new Float32Array(this.anR.fftSize);
      this._fd = new Uint8Array(this.spec.frequencyBinCount);
      return ctx;
    }

    setVolume(v) { this.volume = v; if (this.master) this.master.gain.value = v; }

    _buffer(channels, sampleRate, key) {
      if (key != null && key === this._bufKey && this._buf) return this._buf;
      // Web Audio guarantees 8–96 kHz buffers; resample anything outside that range.
      const rate = Math.min(96000, Math.max(8000, sampleRate));
      if (rate !== sampleRate && root.DSP) channels = root.DSP.resample(channels, sampleRate, rate);
      const buf = this.ctx.createBuffer(channels.length, Math.max(1, channels[0].length), rate);
      channels.forEach((c, i) => buf.copyToChannel(c, i));
      this._bufKey = key; this._buf = buf;
      return buf;
    }

    /** Play [start,end) samples. key identifies the document version (buffer is cached). */
    play({ channels, sampleRate, start, end, loop, loopStart, key, onEnded }) {
      this.ensure(); this.stopSource();
      if (!channels.length || end <= start) return false;
      const buf = this._buffer(channels, sampleRate, key);
      const src = this.ctx.createBufferSource(); src.buffer = buf; src.connect(this.master);
      if (loop) { src.loop = true; src.loopStart = (loopStart === undefined ? start : loopStart) / sampleRate; src.loopEnd = end / sampleRate; src.start(0, start / sampleRate); }
      else src.start(0, start / sampleRate, (end - start) / sampleRate);
      src.onended = () => { if (this.src === src) { this.playing = false; this.src = null; onEnded && onEnded(); } };
      this.src = src; this.playing = true; this.loop = !!loop;
      this.region = { start, end, sampleRate, loopStart: loopStart === undefined ? start : loopStart }; this.startedAt = this.ctx.currentTime;
      return true;
    }

    /** One-shot preview of arbitrary channels (not cached). */
    preview(channels, sampleRate, onEnded) {
      this._bufKey = null;
      return this.play({ channels, sampleRate, start: 0, end: channels[0].length, loop: false, key: null, onEnded });
    }

    stopSource() {
      if (this.src) { const s = this.src; this.src = null; s.onended = null; try { s.stop(); } catch (e) { /* already stopped */ } s.disconnect(); }
      this.playing = false;
    }

    /** Current playback position in samples (document coordinates). */
    position() {
      if (!this.playing || !this.region) return null;
      const { start, end, sampleRate, loopStart } = this.region;
      let p = start + (this.ctx.currentTime - this.startedAt) * sampleRate;
      if (this.loop && p >= end) p = loopStart + ((p - loopStart) % Math.max(1, end - loopStart));
      return Math.min(p, end);
    }

    /** Toggle looping on the running source (loops the region it was started with). */
    setLoop(on) {
      this.loop = !!on;
      if (this.src && this.region) {
        const { end, sampleRate, loopStart } = this.region;
        this.src.loopStart = loopStart / sampleRate; this.src.loopEnd = end / sampleRate; this.src.loop = !!on;
      }
    }

    /** Peak levels 0..1 per channel; null when idle. */
    levels() {
      if (!this.ctx || !this.playing && !(this.rec)) return [0, 0];
      const peak = (an, buf) => { an.getFloatTimeDomainData(buf); let m = 0; for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > m) m = a; } return m; };
      if (this.rec) return this.rec.levels();
      const l = peak(this.anL, this._tdL), r = this.src && this.src.buffer && this.src.buffer.numberOfChannels < 2 ? l : peak(this.anR, this._tdR);
      return [l, r];
    }

    spectrum() { if (!this.ctx || !this.playing) return null; this.spec.getByteFrequencyData(this._fd); return { data: this._fd, sampleRate: this.ctx.sampleRate }; }

    /* ---------- recording ---------- */
    async startRecording() {
      if (this.rec) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Microphone access is not available (needs HTTPS or localhost).');
      this.ensure(); this.stopSource();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } });
      const ctx = this.ctx, source = ctx.createMediaStreamSource(stream);
      const nch = Math.min(2, (stream.getAudioTracks()[0].getSettings().channelCount) || 1);
      const chunks = Array.from({ length: nch }, () => []);
      const lvl = new Float32Array(nch);
      const push = (arrs) => { for (let c = 0; c < nch; c++) { const a = arrs[Math.min(c, arrs.length - 1)]; chunks[c].push(a.slice()); let m = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > m) m = v; } lvl[c] = Math.max(m, lvl[c] * 0.9); } };
      let node, kind;
      try {
        const code = `class R extends AudioWorkletProcessor{process(i){const x=i[0];if(x&&x.length)this.port.postMessage(x.map(c=>c.slice()));return true}}registerProcessor('rec-proc',R)`;
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
        node = new AudioWorkletNode(ctx, 'rec-proc', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: nch, channelCountMode: 'explicit' });
        node.port.onmessage = (e) => push(e.data); kind = 'worklet';
      } catch (err) {
        node = ctx.createScriptProcessor(4096, nch, 1);
        node.onaudioprocess = (e) => { const a = []; for (let c = 0; c < nch; c++) a.push(e.inputBuffer.getChannelData(c)); push(a); }; kind = 'script';
      }
      const mute = ctx.createGain(); mute.gain.value = 0; // keep the graph pulled without monitoring the mic
      source.connect(node); node.connect(mute); mute.connect(ctx.destination);
      const startedAt = performance.now();
      this.rec = {
        kind, nch, sampleRate: ctx.sampleRate, startedAt,
        seconds: () => (performance.now() - startedAt) / 1000,
        levels: () => [lvl[0], lvl[nch > 1 ? 1 : 0]],
        stop: () => {
          source.disconnect(); node.disconnect(); mute.disconnect(); if (node.port) node.port.onmessage = null;
          stream.getTracks().forEach((t) => t.stop());
          const channels = chunks.map((list) => { const n = list.reduce((a, b) => a + b.length, 0), o = new Float32Array(n); let p = 0; for (const b of list) { o.set(b, p); p += b.length; } return o; });
          this.rec = null;
          return { channels, sampleRate: ctx.sampleRate };
        },
      };
    }
    stopRecording() { return this.rec ? this.rec.stop() : null; }

    /** Decode any browser-supported compressed format (output at the context's sample rate). */
    async decode(arrayBuffer) {
      this.ensure();
      const ab = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
      return { sampleRate: ab.sampleRate, channels: Array.from({ length: ab.numberOfChannels }, (_, i) => ab.getChannelData(i).slice()) };
    }
  }

  root.Engine = Engine;
})(typeof self !== 'undefined' ? self : this);
