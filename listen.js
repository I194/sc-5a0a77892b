// Слух тренажёра: по звуку с микрофона отвечает, ударили ли сейчас по данной клавише.
// Смотрит не на весь звук, а на то, что в нём только что выросло: у новой ноты разом
// поднимаются основной тон и обертоны, а уже звучащие ноты только затухают.
// Ноты здесь в MIDI-номерах (60 = C4).
(function (root) {
  'use strict';

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  const DEF = {
    peakDb: 12,     // насколько пик должен торчать над местным фоном
    rangeDb: 45,    // пики тише самого громкого на столько дБ не считаются
    riseDb: 4,      // на сколько дБ пик должен вырасти, чтобы считаться новым
    silence: 0.002, // уровень, ниже которого кадр считается тишиной
    lagA: 3,        // с какими прошлыми кадрами сравниваем (от и до)
    lagB: 5,
    need: 2,        // сколько пиков ноты должно вырасти разом
    score: 20,      // и на сколько дБ в сумме
    margin: 3,      // на сколько нота должна обойти соседние клавиши
    againDb: 35,    // нижний тон ноты не тише самого громкого пика на столько дБ
    subDb: 12       // насколько тише могут быть «чужие» пики ноты снизу
  };
  const HISTORY = 8;

  function Detector(sampleRate, size, lo, hi, opts) {
    this.o = Object.assign({}, DEF, opts || {});
    this.sr = sampleRate;
    this.N = size || 8192;
    this.lo = lo || 40;
    this.hi = hi || 91;
    this.binHz = this.sr / this.N;
    this.resolveHz = 42 * this.binHz; // ниже этой частоты соседние полутона сливаются в один пик
    this.win = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (this.N - 1));
    this.re = new Float32Array(this.N);
    this.im = new Float32Array(this.N);
    this.hist = [];
    for (let i = 0; i < HISTORY; i++) this.hist.push(new Float32Array(this.N / 2).fill(-120));
    this.L = this.hist[0];                      // спектр в дБ
    this.ref = new Float32Array(this.N / 2);    // каким он был четверть секунды назад
    this.floor = new Float32Array(this.N / 2);  // местный фон
    this.pre = new Float64Array(this.N / 2 + 1);
    this.max = -200;
    this.rms = 0;
    this.frame = 0;
    this.notes = {};
    this.M = {};
    for (let n = this.lo; n <= this.hi; n++) this.notes[n] = { rising: false, sub: 0, level: -200, last: -99, start: -99 };
  }

  Detector.prototype.freq = function (n) { return 440 * Math.pow(2, (n - 69) / 12); };

  // Пик около частоты f (h = номер обертона: у струны верхние обертоны чуть выше кратных).
  Detector.prototype.peak = function (f, h) {
    const half = this.N / 2;
    const a = Math.max(2, Math.floor(f * (1 - 0.017) / this.binHz));
    const b = Math.min(half - 3, Math.ceil(f * (1 + 0.017 + 0.0004 * h * h) / this.binHz));
    if (b <= a) return null;
    const L = this.L;
    let km = a;
    for (let k = a + 1; k <= b; k++) if (L[k] > L[km]) km = k;
    const l = L[km];
    const isMax = l >= L[km - 1] && l >= L[km + 1] && l > L[km - 2] && l > L[km + 2];
    const ok = isMax && l - this.floor[km] >= this.o.peakDb && l >= this.max - this.o.rangeDb;
    const was = Math.max(this.ref[km - 1], this.ref[km], this.ref[km + 1]);
    return { l: l, ok: ok, rise: l - was, up: ok && l - was >= this.o.riseDb };
  };

  Detector.prototype.measure = function (n) {
    const f0 = this.freq(n), top = Math.min(5200, this.sr * 0.45);
    let up = 0, total = 0, odd = null, oddOk = false, lev = -200, score = 0, base = false;
    for (let h = 1; h <= 6 && h * f0 < top; h++) {
      const p = this.peak(h * f0, h);
      if (!p) continue;
      total++;
      if (p.up) { up++; score += Math.min(p.rise, 20); }
      if (h <= 2 && p.ok) base = true;
      if (h % 2 && odd === null && h * f0 >= this.resolveHz) { odd = h; oddOk = p.ok; lev = p.l; }
    }
    // Нота считается взятой, если её нижний различимый тон стоит пиком, а несколько её пиков
    // разом выросли. Повтор на педали поднимает в основном верхние обертоны, новая нота все.
    // У низкой ноты основной тон не отделить от соседних клавиш, но звук около него или октавой выше быть обязан:
    // иначе за неё сойдёт нота квинтой выше, у которой совпадает третий обертон.
    const rising = oddOk && base && lev >= this.max - this.o.againDb && up >= Math.min(this.o.need, total) && score >= this.o.score * Math.min(1, total / 4);
    // Не обертоны ли это ноты, по которой ударили ниже? Тогда между нашими пиками растут её собственные.
    let sub = 0, subF = null;
    if (rising) {
      for (const k of [2, 3, 4, 5]) {
        const mult = k === 2 ? [0.5, 1.5, 2.5] : k === 3 ? [2 / 3, 4 / 3, 5 / 3] : k === 4 ? [0.75, 1.25, 1.75] : [0.8, 1.2, 1.4];
        let seen = 0;
        const strong = [];
        for (const m of mult) {
          if (m * f0 < this.resolveHz) continue;
          const p = this.peak(m * f0, Math.round(m * k));
          seen++;
          if (p && p.up && p.l >= lev - this.o.subDb) strong.push(m * f0);
        }
        if (seen >= 2 && strong.length >= 2) { sub = k; subF = strong; break; }
      }
    }
    return { rising: rising, level: lev, sub: sub, subF: subF, score: score };
  };

  // Новый кадр звука: Float32Array длиной N. Кадры подаются примерно каждые 40 мс.
  Detector.prototype.push = function (frame) {
    const N = this.N, half = N / 2, re = this.re, im = this.im;
    let sum = 0;
    for (let i = 0; i < N; i++) { const v = frame[i]; sum += v * v; re[i] = v * this.win[i]; im[i] = 0; }
    this.rms = Math.sqrt(sum / N);
    this.frame++;
    const L = this.hist[this.frame % HISTORY];
    this.L = L;
    if (this.rms < this.o.silence) {
      // Тишина: спектр не считаем вовсе. Пока никто не играет, слух почти не тратит процессор.
      L.fill(-120);
      this.max = -200;
      for (let n = this.lo; n <= this.hi; n++) { const s = this.notes[n]; s.rising = false; s.level = -200; s.score = 0; }
      return;
    }
    fft(re, im);
    let max = -200;
    this.pre[0] = 0;
    for (let k = 0; k < half; k++) {
      const l = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-12);
      L[k] = l;
      if (l > max && k > 8) max = l;
      this.pre[k + 1] = this.pre[k] + l;
    }
    this.max = max;
    for (let k = 0; k < half; k++) {
      const w = Math.max(8, Math.round(k * 0.15)), a = Math.max(0, k - w), b = Math.min(half, k + w + 1);
      this.floor[k] = (this.pre[b] - this.pre[a]) / (b - a);
    }
    // с чем сравниваем: самый громкий из кадров lagA..lagB назад
    const ref = this.ref;
    ref.fill(-200);
    for (let i = this.o.lagA; i <= this.o.lagB; i++) {
      const H = this.hist[(this.frame - i + HISTORY * 8) % HISTORY];
      for (let k = 0; k < half; k++) if (H[k] > ref[k]) ref[k] = H[k];
    }
    const M = this.M;
    for (let n = this.lo - 2; n <= this.hi + 2; n++) M[n] = this.measure(n);
    for (let n = this.lo; n <= this.hi; n++) {
      const s = this.notes[n], m = M[n];
      // соседняя клавиша набрала больше: значит, взяли её
      const best = Math.max(M[n - 2].score, M[n - 1].score, M[n + 1].score, M[n + 2].score);
      const rising = m.rising && m.score >= best + this.o.margin;
      if (rising) {
        if (this.frame - s.last > 2) s.start = this.frame; // началась новая волна
        s.last = this.frame;
        s.sub = m.sub;
        s.subF = m.subF;
      }
      s.rising = rising;
      s.level = m.level;
      s.score = m.score;
    }
  };

  // Ударили ли по клавише n за последние frames кадров.
  // expected: ноты той же руки, которые по заданию берутся вместе с ней. Если среди них есть та, чьим
  // обертоном могла бы быть n, или «чужие» пики принадлежат им, это не повод для отказа.
  // along: что в тот же миг берёт другая рука. Её октаву и квинту через октаву от самой ноты
  // не отличить, поэтому они тоже не повод для отказа; более далёкие обертоны отличимы.
  Detector.prototype.struck = function (n, frames, expected, along) {
    const s = this.notes[n];
    if (!s || this.frame - s.last > (frames || 1) - 1) return false;
    if (s.sub) {
      const below = n - [0, 0, 12, 19, 24, 28][s.sub];
      if (expected && expected.indexOf(below) >= 0) return true;
      if (s.sub <= 3 && along && along.indexOf(below) >= 0) return true;
      let foreign = 0;
      for (const f of s.subF) {
        let theirs = false;
        if (expected) for (const m of expected) {
          if (m === n) continue;
          const fm = this.freq(m), h = Math.round(f / fm);
          if (h >= 1 && h <= 8 && Math.abs(f / (h * fm) - 1) < 0.02) { theirs = true; break; }
        }
        if (!theirs) foreign++;
      }
      if (foreign >= 2) return false;
    }
    return true;
  };

  // Что сейчас взято, по мнению слуха: самые уверенные клавиши этого кадра, без тех,
  // что объясняются нотой ниже. Для показа на экране, не для проверки задания.
  Detector.prototype.heard = function () {
    let top = 0;
    const cand = [];
    for (let n = this.lo; n <= this.hi; n++) {
      const s = this.notes[n];
      if (!s.rising || s.sub) continue;
      cand.push(n);
      if (s.score > top) top = s.score;
    }
    const out = [];
    for (const n of cand) {
      const s = this.notes[n];
      if (s.score < top * 0.6) continue;
      let shadow = false;
      for (const d of [12, 19, 24, 28, 31, -12]) {
        const b = this.notes[n - d];
        if (b && b.rising && !b.sub && (d > 0 ? b.score >= s.score * 0.5 : b.score > s.score * 1.5)) { shadow = true; break; }
      }
      if (!shadow) out.push(n);
    }
    return out;
  };

  const api = { Detector: Detector, fft: fft };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Listen = api;
})(typeof window !== 'undefined' ? window : globalThis);
