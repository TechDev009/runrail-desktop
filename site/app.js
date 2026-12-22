/* Progressive enhancements for the Runrail Desktop marketing site */
(() => {
  // 1. Rail yard demo: one lane at a time stops at its signal until the visitor answers.
  const yard = document.getElementById('yard');
  if (yard) {
    const HOLD = 0.62;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const $ = (selector) => yard.querySelector(selector);
    const title = $('[data-title]');
    const cmd = $('[data-cmd]');
    const risk = $('[data-risk]');
    const approve = $('[data-approve]');
    const deny = $('[data-deny]');
    const count = $('[data-count]');
    const announce = $('[data-announce]');

    const asks = {
      claude: ['git commit -am "fix login loop"', 'Medium risk'],
      codex: ['rm -rf dist && bun run build', 'High risk'],
      copilot: ['bun add zod', 'Medium risk'],
      opencode: ['git push origin feat/search', 'High risk'],
    };
    const speeds = { claude: 0.075, codex: 0.095, copilot: 0.06, opencode: 0.085 };

    const lanes = [...yard.querySelectorAll('.lane')].map((el) => ({
      el,
      id: el.dataset.lane,
      name: el.querySelector('strong').textContent,
      state: el.querySelector('.lane-state'),
      p: Number(el.style.getPropertyValue('--p')),
      wait: 0,
    }));

    let gate = lanes.find((lane) => lane.el.classList.contains('is-held'));
    let held = gate;
    let ready = 0;
    let cooldown = 0;

    const draw = (lane, label, mode) => {
      lane.el.style.setProperty('--p', lane.p.toFixed(4));
      lane.el.classList.toggle('is-held', mode === 'held');
      lane.el.classList.toggle('is-done', mode === 'done');
      if (lane.state.textContent !== label) lane.state.textContent = label;
    };

    const clear = (message) => {
      held = null;
      title.textContent = message;
      cmd.textContent = 'Every signal is green.';
      risk.hidden = true;
      approve.disabled = deny.disabled = true;
    };

    const stop = (lane) => {
      held = lane;
      lane.p = HOLD;
      const [command, level] = asks[lane.id];
      const who = document.createElement('b');
      who.textContent = lane.name;
      title.replaceChildren(who, ' wants to run a command');
      cmd.textContent = command;
      risk.textContent = level;
      risk.hidden = false;
      approve.disabled = deny.disabled = false;
      draw(lane, 'Needs you', 'held');
      announce.textContent = `${lane.name} wants to run ${command}. ${level}.`;
    };

    const finish = (lane) => {
      lane.p = 1;
      lane.wait = 2.6;
      ready += 1;
      count.textContent = String(ready);
      draw(lane, 'Ready to review', 'done');
    };

    // The next lane still short of its signal becomes the one that will ask.
    const pickGate = () => {
      const from = lanes.indexOf(gate);
      for (let step = 1; step <= lanes.length; step += 1) {
        const lane = lanes[(from + step) % lanes.length];
        if (!lane.wait && lane.p < HOLD - 0.05) return lane;
      }
      return null;
    };

    approve.addEventListener('click', () => {
      if (!held) return;
      const lane = held;
      gate = null;
      clear(`Approved. ${lane.name} is moving.`);
      announce.textContent = `Approved. ${lane.name} is moving.`;
      cooldown = 2.5;
      if (still.matches) {
        finish(lane);
        gate = lane;
        const next = pickGate();
        if (next) stop((gate = next));
      } else {
        draw(lane, 'Working', '');
      }
    });

    deny.addEventListener('click', () => {
      if (!held) return;
      const lane = held;
      gate = lane;
      clear(`Denied. ${lane.name} is trying another way.`);
      announce.textContent = `Denied. ${lane.name} is trying another way.`;
      asks[lane.id] = ['bun test', 'Low risk'];
      lane.p = 0.2;
      draw(lane, 'Rethinking', '');
      if (still.matches) stop(lane);
    });

    let last = 0;
    let frame = 0;
    const tick = (now) => {
      // Capped so a throttled tab does not teleport the trains.
      const dt = Math.min((now - (last || now)) / 1000, 0.05);
      last = now;

      if (!gate) {
        cooldown -= dt;
        if (cooldown <= 0) gate = pickGate();
      }

      for (const lane of lanes) {
        if (lane === held) continue;
        if (lane.wait > 0) {
          lane.wait -= dt;
          if (lane.wait <= 0) {
            lane.wait = 0;
            lane.p = 0;
            draw(lane, 'Working', '');
          }
          continue;
        }
        const before = lane.p;
        lane.p += speeds[lane.id] * dt;
        if (lane === gate && before <= HOLD && lane.p >= HOLD) stop(lane);
        else if (lane.p >= 1) finish(lane);
        else draw(lane, 'Working', '');
      }
      frame = requestAnimationFrame(tick);
    };

    let visible = true;
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (visible && !still.matches) frame = requestAnimationFrame(tick);
    };
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        sync();
      }).observe(yard);
    }
    still.addEventListener('change', sync);
    sync();
  }

  // 2. Copy-to-clipboard buttons for install commands
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    const defaultLabel = btn.textContent;
    let timer;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = 'Copied';
        const live = document.getElementById('copy-status');
        if (live) live.textContent = 'Copied install command to clipboard.';
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.textContent = defaultLabel;
        }, 1800);
      } catch {
        btn.textContent = 'Select & copy';
      }
    });
  });

  // 3. Fallback for lazy-loaded video poster in browsers without native media lazy loading
  if (!Object.hasOwn(HTMLMediaElement.prototype, 'loading') && 'IntersectionObserver' in window) {
    const videoObserver = new IntersectionObserver(
      (entries, obs) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const video = entry.target;
          if (video.dataset.poster) {
            video.poster = video.dataset.poster;
            delete video.dataset.poster;
          }
          obs.unobserve(video);
        }
      },
      { rootMargin: '200px 0px' },
    );
    document.querySelectorAll('video[loading="lazy"]').forEach((v) => videoObserver.observe(v));
  }
})();
