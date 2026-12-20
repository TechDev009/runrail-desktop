/* Progressive enhancements for Runrail Desktop marketing site */
(() => {
  // 1. Accessible ARIA tab switcher for the redesigned workspace showcase
  const tablist = document.querySelector('[role="tablist"]');
  if (tablist) {
    const tabs = [...tablist.querySelectorAll('[role="tab"]')];
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute('aria-controls')));

    const activate = (nextTab, focusTab = false) => {
      tabs.forEach((tab, idx) => {
        const selected = tab === nextTab;
        tab.setAttribute('aria-selected', String(selected));
        tab.setAttribute('tabindex', selected ? '0' : '-1');
        if (panels[idx]) panels[idx].hidden = !selected;
      });
      if (focusTab) nextTab.focus();
    };

    tabs.forEach((tab, idx) => {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', (event) => {
        let targetIdx = null;
        if (event.key === 'ArrowRight') targetIdx = (idx + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') targetIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') targetIdx = 0;
        else if (event.key === 'End') targetIdx = tabs.length - 1;
        if (targetIdx !== null) {
          event.preventDefault();
          activate(tabs[targetIdx], true);
        }
      });
    });
  }

  // 2. Copy-to-clipboard buttons for install commands
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    const defaultLabel = btn.textContent;
    let timer;
    btn.addEventListener('click', async () => {
      const value = btn.getAttribute('data-copy');
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        btn.textContent = 'Copied';
        btn.classList.add('is-copied');
        const live = document.getElementById('copy-status');
        if (live) live.textContent = 'Copied install command to clipboard.';
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.textContent = defaultLabel;
          btn.classList.remove('is-copied');
        }, 1800);
      } catch {
        btn.textContent = 'Select & copy';
      }
    });
  });

  // 3. Scroll-synced active link inside the sticky Feature Stack index
  const indexLinks = [...document.querySelectorAll('.stack-index a[href^="#"]')];
  if (indexLinks.length && 'IntersectionObserver' in window) {
    const map = new Map(
      indexLinks.map((link) => [link.getAttribute('href').slice(1), link]),
    );
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const active = map.get(entry.target.id);
          if (!active) continue;
          indexLinks.forEach((link) => {
            link.classList.toggle('is-active', link === active);
            if (link === active) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
          });
        }
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: 0 },
    );
    map.forEach((_, id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
  }

  // 4. Fallback for lazy-loaded video poster/preload in browsers without native media lazy loading
  if (!Object.hasOwn(HTMLMediaElement.prototype, 'loading') && 'IntersectionObserver' in window) {
    const lazyVideos = document.querySelectorAll('video[loading="lazy"]');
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
    lazyVideos.forEach((v) => videoObserver.observe(v));
  }
})();
