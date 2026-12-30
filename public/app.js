(() => {
  const el = (id) => document.getElementById(id);
  const card = el('card'), prog = el('prog'), dot = el('dot'), stateEl = el('state'), subEl = el('sub'), keysEl = el('keys'), countEl = el('count'), provsEl = el('provs');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rain = el('rain'); const ctx = rain.getContext ? rain.getContext('2d') : null;
  let drops = [], W = 0, H = 0, dpr = 1, paused = false, done = 0, total = 0;
  function resize() { dpr = Math.min(window.devicePixelRatio || 1, 2); W = rain.clientWidth; H = rain.clientHeight; rain.width = W * dpr; rain.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
  function seed() { drops = Array.from({ length: 12 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: 1 + Math.random() * 2.2, v: 0.2 + Math.random() * 0.7, a: 0.15 + Math.random() * 0.5 })); }
  function loop() { if (!ctx || reduce) return; ctx.clearRect(0, 0, W, H); for (const d of drops) { d.y += d.v; if (d.y > H + 4) { d.y = -4; d.x = Math.random() * W; } ctx.globalAlpha = d.a; ctx.fillStyle = paused ? '#8a8781' : '#e39072'; ctx.beginPath(); ctx.arc(d.x, d.y, d.s, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; requestAnimationFrame(loop); }
  resize(); seed(); addEventListener('resize', () => { resize(); seed(); });
  if (!reduce) requestAnimationFrame(loop);
  function setDial(p) { const c = 327; prog.setAttribute('stroke-dashoffset', String(c - c * Math.max(0, Math.min(1, p)))); dot.style.transform = 'rotate(' + (p * 360) + 'deg)'; }
  async function refresh() {
    try {
      const s = await (await fetch('/api/state')).json();
      const accounts = s.accounts || [];
      total = accounts.length; done = accounts.filter(a => a.active).length;
      countEl.textContent = String(total);
      subEl.textContent = total + ' contas · ' + done + ' ativa' + (done === 1 ? '' : 's');
      provsEl.textContent = (s.providers || ['claude', 'codex']).join(', ');
      keysEl.innerHTML = accounts.map(a => '<div class="key ' + (a.active ? 'active' : '') + '"><span class="led"></span><span class="key-name">' + (a.email || a.id) + '</span><span class="key-prov">' + a.provider + '</span></div>').join('') || '<div class="key"><span class="key-name">nenhuma conta no pool</span></div>';
      setDial(total ? done / Math.min(total, 10) : 0);
    } catch (e) {}
  }
  el('toggle').addEventListener('click', () => { paused = !paused; card.dataset.on = String(!paused); el('toggle').textContent = paused ? 'ativar' : 'pausar'; stateEl.textContent = paused ? 'pausado' : 'pronto'; });
  refresh(); setInterval(refresh, 3000);
})();