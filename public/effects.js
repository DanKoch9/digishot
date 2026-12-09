// --- 1. Sound Synthesizer via Web Audio API ---
class SoundSynth {
  constructor() {
    this.ctx = null;
    this.shutterBuffer = null;
  }
  getContext() {
    if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  playShutter() {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      if (!this.shutterBuffer) {
        const len = Math.floor(ctx.sampleRate * 0.05);
        const b = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = b.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.2));
        this.shutterBuffer = b;
      }
      const n = ctx.createBufferSource();
      n.buffer = this.shutterBuffer;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(1400, now);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.7, now);
      g.gain.exponentialRampToValueAtTime(0.01, now + 0.05);
      n.connect(f);
      f.connect(g);
      g.connect(ctx.destination);
      n.start(now);
    } catch (e) {}
  }
  playFlashCharge() {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1200, now);
      osc.frequency.exponentialRampToValueAtTime(5200, now + 0.4);
      g.gain.setValueAtTime(0.01, now);
      g.gain.linearRampToValueAtTime(0.12, now + 0.3);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.45);
    } catch (e) {}
  }
  playClick() {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1200, now);
      osc.frequency.exponentialRampToValueAtTime(400, now + 0.02);
      g.gain.setValueAtTime(0.1, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.03);
    } catch (e) {}
  }
}
export const sound = new SoundSynth();

// --- 6. Flash Simulation Trigger ---
export function triggerFlash() {
  sound.playShutter();
  sound.playFlashCharge();

  const overlay = document.getElementById('flash-overlay');
  if (overlay) {
    overlay.classList.remove('hidden');
    overlay.classList.remove('animate-flash-burst');
    void overlay.offsetWidth;
    overlay.classList.add('animate-flash-burst');
    setTimeout(() => {
      overlay.classList.add('hidden');
      overlay.classList.remove('animate-flash-burst');
    }, 700);
  }

  const burstCircle = document.getElementById('camera-burst-circle');
  if (burstCircle) {
    burstCircle.style.opacity = '1';
    burstCircle.style.transform = 'scale(2.5)';
    setTimeout(() => {
      burstCircle.style.opacity = '0';
      burstCircle.style.transform = 'scale(1)';
    }, 450);
  }
}

