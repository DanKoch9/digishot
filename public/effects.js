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

// --- 2. Confetti Particle Canvas Generator ---
let confettiRafId = null;
export function fireConfetti() {
  if (confettiRafId) {
    cancelAnimationFrame(confettiRafId);
    confettiRafId = null;
  }
  const c = document.getElementById('confetti-canvas');
  if (!c) return;
  const ctx = c.getContext('2d');
  c.width = window.innerWidth;
  c.height = window.innerHeight;
  const particles = [];
  const colors = ['#A2B997', '#FF70A6', '#70EEFF', '#FFFFFF', '#FCD34D'];
  for (let i = 0; i < 90; i++) {
    particles.push({
      x: c.width / 2,
      y: c.height * 0.55,
      vx: (Math.random() - 0.5) * 14,
      vy: (Math.random() - 0.8) * 16,
      size: Math.random() * 8 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * 360,
      vRot: (Math.random() - 0.5) * 10,
      opacity: 1
    });
  }
  let frames = 0;
  function render() {
    ctx.clearRect(0, 0, c.width, c.height);
    particles.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.35;
      p.rotation += p.vRot;
      p.opacity -= 0.012;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.opacity);
      ctx.translate(p.x, p.y);
      ctx.rotate((p.rotation * Math.PI) / 180);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
    });
    frames++;
    if (frames < 90) {
      confettiRafId = requestAnimationFrame(render);
    } else {
      ctx.clearRect(0, 0, c.width, c.height);
      confettiRafId = null;
    }
  }
  confettiRafId = requestAnimationFrame(render);
}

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

