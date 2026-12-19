import { h } from './dom.js';
import { ICONS, svg } from './icons.js';

// Animate a copy. Only the Library's normal drop handler may change a book.
export function demonstrateDrag(layer, book, collection, complete) {
  const heading = collection ?? h('div.collection.tour-example', { inert: true },
    h('span.collection-name', 'Field guides'), h('span.collection-count', '1'));
  if (!collection) book.parentElement.prepend(heading);
  const copy = h('div.tour-copy', h('span.tool-icon', { innerHTML: ICONS.library }),
    h('span', book.title));
  const cursor = h('div.tour-cursor', { innerHTML: svg('<path fill="white" stroke="#171921" stroke-width="1" d="M1 1l12 8-5 1 3 5-3 1-3-6-4 3z"/>') });
  const ring = h('div.tour-ring');
  const cue = h('div.tour-cue');
  const trace = h('canvas.tour-trace');
  const badge = h('span.tour-count', String(Number(heading.querySelector('.collection-count').textContent) + 1));
  const film = h('div.tour-film', { 'aria-hidden': 'true' }, trace, copy, cursor, ring, cue, badge);
  layer.append(film);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  book.addEventListener('dragstart', () => { film.hidden = true; }, { signal });
  book.addEventListener('dragend', () => { film.hidden = false; }, { signal });
  if (collection) heading.addEventListener('drop', complete, { signal });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame, from, to;
  const start = performance.now();
  function position() {
    from = book.getBoundingClientRect();
    to = heading.getBoundingClientRect();
    const count = heading.querySelector('.collection-count').getBoundingClientRect();
    move(badge, count.left + count.width / 2 - 10, count.top + count.height / 2 - 10, 1);
    trace.width = innerWidth;
    trace.height = innerHeight;
    const ctx = trace.getContext('2d');
    ctx.strokeStyle = getComputedStyle(trace).color;
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 5]);
    ctx.moveTo(from.left + 83, from.top + from.height / 2);
    ctx.quadraticCurveTo(to.right - 30, from.top + from.height / 2 - 12, to.right - 55, to.top + to.height / 2);
    ctx.stroke();
  }
  function move(el, x, y, opacity) {
    el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    el.style.opacity = opacity;
  }
  const clamp = n => Math.max(0, Math.min(1, n));
  const ease = n => n * n * (3 - 2 * n);
  function tick(now) {
    const t = film.hidden ? 0 : reduced ? 2.38 : ((now - start) / 1000) % 5.9;
    const p = ease(clamp((t - 1.35) / 1.85));
    const x0 = from.left + 83, y0 = from.top + from.height / 2;
    const x1 = to.right - 55, y1 = to.top + to.height / 2;
    const x = x0 + (x1 - x0) * p + 20 * Math.sin(Math.PI * p);
    const y = y0 + (y1 - y0) * p;
    const landed = t >= 3.82 && t < 5.42;
    book.classList.toggle('tour-carried', t >= 1.03 && t < 3.82);
    book.classList.toggle('tour-landed', landed);
    heading.classList.toggle('tour-over', t > 2.8 && t < 5.42);
    const message = t < 1.35 ? 'Click and hold' : t < 3.2 ? 'Drag to collection' : t < 3.82 ? 'Release' : 'Added';
    if (cue.textContent !== message) cue.textContent = message;
    move(cue, to.right - cue.offsetWidth - 4, to.top - 32, clamp(t * 6) * clamp((5.42 - t) * 4));
    move(copy, x - 68, y - 29 + 14 * (1 - p), clamp((t - 1.03) * 6) * clamp((3.86 - t) * 7));
    move(cursor, x + 34 * (1 - ease(clamp(t / .7))), y + 25 * (1 - ease(clamp(t / .7))), clamp(t * 5) * clamp((4.35 - t) * 3));
    const pulse = t < 3.6 ? t - .72 : t - 3.76;
    move(ring, x - 14, y - 14, pulse >= 0 ? clamp(1 - pulse / .55) : 0);
    trace.hidden = t <= 1.05 || t >= 3.85;
    badge.hidden = !landed;
    if (!reduced) frame = requestAnimationFrame(tick);
  }
  position();
  tick(start);
  return {
    heading, position,
    remove() {
      cancelAnimationFrame(frame);
      lifetime.abort();
      film.remove();
      book.classList.remove('tour-carried', 'tour-landed');
      heading.classList.remove('tour-over');
      if (!collection) heading.remove();
    },
  };
}
