import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';
import { moveMenuFocus } from './menu.js';

const KEY = 'speech';
const RATES = { least: 0.5, most: 2, step: 0.1 };
const INPUT_GRACE_MS = 350;
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd, figcaption, th, td';
const SKIPPED = '.source_host, .credits, pre, script, style';

export const SPEAKING_CSS = `.readknit-speaking { background: rgb(10 100 216 / 0.14); border-radius: 3px; box-shadow: 0 0 0 4px rgb(10 100 216 / 0.14); }
.readknit-target { position: relative; }
.readknit-target:not(.readknit-speaking) { background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 4px; }
button.readknit-play {
  all: initial; position: absolute; z-index: 1; top: 0; right: 100%; cursor: pointer;
  display: flex; justify-content: center; align-items: center; width: 30px; height: 26px;
}
button.readknit-play svg {
  box-sizing: border-box; width: 23px; height: 23px; padding: 4px; border-radius: 50%;
  color: light-dark(#3447d4, #b7c0ff); background: light-dark(white, #28282e); box-shadow: 0 1px 5px #0003;
}
button.readknit-play:is(:hover, :focus-visible) svg { outline: 1px solid currentColor; }
button.readknit-play.inside { right: 0; }
`;

function readable(element) {
  return !element.closest(SKIPPED) && !element.querySelector(BLOCKS);
}

function blocksOf(root) {
  if (!root) {
    return [];
  }
  return [...root.querySelectorAll(BLOCKS)]
    .filter(readable)
    .map((element) => ({ element, text: element.innerText.replace(/\s+/g, ' ').trim() }))
    .filter(({ text }) => /[\p{L}\p{N}]/u.test(text));
}

function sentencesOf(text, lang) {
  const sentences = [];
  let carried = '';
  for (const { segment } of new Intl.Segmenter(lang || undefined, { granularity: 'sentence' }).segment(text)) {
    carried += segment;
    if (/\p{L}/u.test(segment)) {
      sentences.push(carried.trim());
      carried = '';
    }
  }
  return carried.trim() ? [...sentences, carried.trim()] : sentences;
}

const NATURAL_VOICES = 'gjjabgpgjpampikjhjpfhneeoapjbjaf';
const isNatural = (voice) => voice.extensionId === NATURAL_VOICES || /\(Natural\)$/.test(voice.voiceName);

const HAS_NATURAL_VOICES = Boolean(navigator.userAgentData?.brands.some(({ brand }) => brand === 'Google Chrome')) && !/\bCrOS\b/.test(navigator.userAgent);

const quality = (voice) => (isNatural(voice) ? 3 : /premium/i.test(voice.voiceName) ? 2 : /enhanced/i.test(voice.voiceName) ? 1 : 0);

export class Speech {
  constructor({ lang, next, changed }) {
    this.lang = lang || '';
    this.next = next;
    this.changed = changed;
    this.settings = { voice: null, rate: 1, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    this.open = false;
    this.playing = false;
    this.blocks = [];
    this.block = 0;
    this.sentence = 0;
    this.chapter = null;
    this.continuing = false;
    this.turn = 0;
    this.note = '';
    this.voices = null;
    this.buildControls();
  }

  localVoices(voices) {
    const lang = this.lang.toLowerCase().split('-')[0];
    const speaks = (voice) => Number(Boolean(lang) && Boolean(voice.lang?.toLowerCase().startsWith(lang)));
    return voices
      .filter((voice) => !voice.remote && voice.voiceName)
      .sort((a, b) => speaks(b) - speaks(a) || quality(b) - quality(a));
  }

  get voice() {
    const voices = this.voices ?? [];
    return voices.find((voice) => voice.voiceName === this.settings.voice) ?? voices[0] ?? null;
  }

  set(name, value) {
    this.settings[name] = value;
    localStorage.setItem(KEY, JSON.stringify(this.settings));
    if (name === 'voice') this.fillVoices();
    if (this.playing) {
      this.speak();
    }
    this.refresh();
  }

  start(document, chapter) {
    this.open = true;
    this.load(document, chapter);
    this.refresh();
    this.changed();
    // Chrome can return an empty list before local voices are ready. Playback
    // or cancellation advances the turn, so later updates only refresh the menu.
    const turn = this.turn;
    const load = async () => {
      const voices = await chrome.tts.getVoices();
      if (!this.open || this.voicesChanged !== load) return;
      this.voices = this.localVoices(voices);
      this.fillVoices();
      if (this.turn === turn && this.voice) this.play();
      else this.refresh();
    };
    this.voicesChanged = load;
    chrome.tts.onVoicesChanged.addListener(load);
    return load();
  }

  enableParagraphPlayback(document) {
    this.hover = new AbortController();
    const { signal } = this.hover;
    this.watchScrolling(document.ownerDocument.defaultView, signal);
    // Use a single hover button per chapter, even for long books.
    const jump = h('button.readknit-play', {
      type: 'button', 'aria-label': 'Read from here', title: 'Read from here', innerHTML: ICONS.play,
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.seek(jump.parentElement);
        this.play();
      },
    });
    const clear = () => {
      jump.parentElement?.classList.remove('readknit-target');
      jump.remove();
    };
    signal.addEventListener('abort', clear, { once: true });
    // A stationary pointer crosses many paragraphs during a scroll.
    // Only move the hover control when the pointer itself moves.
    document.addEventListener('pointermove', (event) => {
      if (event.buttons || event.pointerType === 'touch') return;
      const target = event.target.closest(BLOCKS);
      if (!target || target === jump.parentElement || !readable(target) || !/[\p{L}\p{N}]/u.test(target.innerText)) return;
      target.classList.add('readknit-target');
      jump.classList.toggle('inside', target.getBoundingClientRect().left < 30);
      target.append(jump);
      target.addEventListener('mouseleave', clear, { once: true, signal });
    }, { signal });
  }

  shown(document, chapter, { scroll = true } = {}) {
    if (!this.open) {
      return;
    }
    const same = chapter === this.chapter;
    const { block, sentence } = this;
    const playing = this.playing || this.continuing;
    this.continuing = false;
    // Keep the first voice request alive if the reader scrolls during discovery.
    if (this.playing) this.silence();
    this.load(document, chapter);
    if (same) {
      this.block = Math.min(block, Math.max(0, this.blocks.length - 1));
      this.sentence = sentence;
    }
    // A continuous scroll or pager jump already positions the chapter.
    this.mark(scroll);
    if (playing) this.play();
    else this.refresh();
  }

  load(document, chapter) {
    this.hover?.abort();
    this.unmark();
    this.document = document;
    this.chapter = chapter;
    this.blocks = blocksOf(document);
    if (this.blocks.length) this.enableParagraphPlayback(document);
    this.block = Math.max(0, this.blocks.findIndex(({ element }) => element.getBoundingClientRect().bottom > 0));
    this.sentence = 0;
    this.note = '';
  }

  play() {
    if (!this.voice) {
      return;
    }
    if (this.block >= this.blocks.length) {
      this.block = 0;
      this.sentence = 0;
    }
    this.playing = true;
    this.note = '';
    this.speak();
    this.refresh();
  }

  pause() {
    this.playing = false;
    this.cancelFollow();
    this.silence();
    this.refresh();
  }

  stop() {
    if (!this.open) {
      return;
    }
    chrome.tts.onVoicesChanged.removeListener(this.voicesChanged);
    this.playing = false;
    this.continuing = false;
    this.silence();
    this.unmark();
    this.hover?.abort();
    this.open = false;
    this.menu.hidePopover();
    this.status.hidden = true;
    this.changed();
  }

  seek(element) {
    const index = this.blocks.findIndex((block) => block.element === element);
    if (index < 0) return;
    // Read from here explicitly resumes following at the clicked paragraph.
    this.busyUntil = 0;
    this.block = index;
    this.sentence = 0;
  }

  silence() {
    this.turn += 1;
    chrome.tts.stop();
  }

  speak() {
    this.silence();
    const block = this.blocks[this.block];
    if (!block) {
      this.playing = false;
      this.unmark();
      // An already loaded chapter can call shown() before next() returns.
      this.continuing = true;
      if (!this.next()) {
        this.continuing = false;
        this.note = 'Reached the end of the book.';
      }
      this.refresh();
      return;
    }
    const sentences = block.sentences ??= sentencesOf(block.text, this.lang);
    if (this.sentence >= sentences.length) {
      this.block += 1;
      this.sentence = 0;
      this.speak();
      this.refresh();
      return;
    }
    this.mark();
    const turn = this.turn;
    const failed = (why) => {
      if (turn === this.turn) {
        this.playing = false;
        this.note = `Couldn't speak: ${why}`;
        this.refresh();
      }
    };
    const { voiceName, extensionId, lang } = this.voice;
    chrome.tts.speak(sentences[this.sentence], {
      voiceName,
      extensionId,
      lang,
      rate: this.settings.rate,
      onEvent: (event) => {
        if (event.type === 'end' && turn === this.turn) {
          this.sentence += 1;
          // Turning the page would replace the passage being inspected.
          // Leave the cursor at the boundary so Play can continue from it.
          if (this.sentence === sentences.length && this.block === this.blocks.length - 1 &&
              (this.offscreen || this.interacting)) {
            this.pause();
            return;
          }
          this.speak();
        } else if (event.type === 'error') {
          failed(event.errorMessage ?? 'speech playback stopped');
        }
      },
    }).catch((error) => failed(error.message));
  }

  watchScrolling(view, signal) {
    const options = { passive: true, signal };
    this.pressed = false;
    this.busyUntil = 0;
    signal.addEventListener('abort', () => this.cancelFollow(), { once: true });
    const interrupt = () => {
      this.busyUntil = performance.now() + INPUT_GRACE_MS;
      this.cancelFollow();
    };
    view.addEventListener('wheel', interrupt, options);
    view.addEventListener('touchmove', interrupt, options);
    view.addEventListener('keydown', interrupt, options);
    view.addEventListener('pointerdown', () => {
      this.pressed = true;
      interrupt();
    }, options);
    const release = () => { this.pressed = false; };
    for (const event of ['pointerup', 'pointercancel', 'blur']) view.addEventListener(event, release, options);
    view.addEventListener('scroll', () => {
      if (view.scrollY !== this.followY) interrupt();
    }, options);
  }

  cancelFollow() {
    cancelAnimationFrame(this.followFrame);
    this.followFrame = null;
    this.followY = null;
  }

  get interacting() {
    return this.pressed || performance.now() < this.busyUntil || !this.document.ownerDocument.getSelection().isCollapsed;
  }

  get offscreen() {
    if (!this.marked || this.followFrame != null) return false;
    const { top, bottom } = this.marked.getBoundingClientRect();
    return bottom <= 0 || top >= this.marked.ownerDocument.defaultView.innerHeight;
  }

  center() {
    const view = this.marked.ownerDocument.defaultView;
    if (view.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.marked.scrollIntoView({ block: 'center', behavior: 'instant' });
      this.followY = view.scrollY;
      return;
    }

    // Own only the speech animation. Cancelling a native smooth scroll by
    // writing scrollTop during wheel input can also cancel the user's momentum.
    const { top, bottom } = this.marked.getBoundingClientRect();
    const distance = (top + bottom - view.innerHeight) / 2;
    const from = this.followY = view.scrollY;
    const start = performance.now();
    const step = now => {
      if (view.scrollY !== this.followY || this.interacting) {
        this.cancelFollow();
        return;
      }
      const progress = Math.min(1, Math.max(0, now - start) / 300);
      const eased = progress * progress * (3 - 2 * progress);
      view.scrollTo({ top: from + distance * eased, behavior: 'instant' });
      this.followY = view.scrollY;
      this.followFrame = progress < 1 ? requestAnimationFrame(step) : null;
    };
    this.followFrame = requestAnimationFrame(step);
  }

  mark(scroll = true) {
    const element = this.blocks[this.block]?.element;
    if (!element || element === this.marked) return;
    // Check the outgoing highlight before moving it. Once the reader has
    // left it behind, only follow again when playback comes back into view.
    const follow = scroll && !this.offscreen && !this.interacting;
    this.unmark();
    this.marked = element;
    element.classList.add('readknit-speaking');
    const { top, bottom } = element.getBoundingClientRect();
    if (follow && (top < 0 || bottom > element.ownerDocument.defaultView.innerHeight)) this.center();
  }

  unmark() {
    this.marked?.classList.remove('readknit-speaking');
    this.marked = null;
    this.cancelFollow();
  }

  buildControls() {
    const rated = (by) => this.set('rate', Math.round(Math.min(RATES.most, Math.max(RATES.least, this.settings.rate + by)) * 10) / 10);
    this.slower = toolButton({ name: 'Slower', icon: ICONS.minus, onclick: () => rated(-RATES.step) });
    this.faster = toolButton({ name: 'Faster', icon: ICONS.plus, onclick: () => rated(RATES.step) });
    this.reset = h('button.tool.size-value', { type: 'button', title: 'Reset speed to 1×', onclick: () => this.set('rate', 1) });
    this.list = h('div.voice-list');
    this.menu = h('div.context-menu.voice-menu', {
      popover: 'auto', role: 'group', 'aria-label': 'Voice and speed', onkeydown: moveMenuFocus,
      ontoggle: (event) => {
        if (event.newState === 'open') this.list.querySelector('[aria-pressed="true"]')?.focus();
      },
    },
      h('div.speed-row', 'Speed', h('div.tool-group', this.slower, this.reset, this.faster)), h('hr'), this.list);
    this.voiceButton = h('button.tool.voice-button', { type: 'button', popoverTargetElement: this.menu });
    this.playButton = toolButton({ name: 'Read aloud', icon: ICONS.play, onclick: () => this.playing ? this.pause() : this.play() });
    this.element = h('div.speech-controls', { role: 'group', 'aria-label': 'Speech' }, this.voiceButton, this.playButton);
    this.status = h('div.status-lines', { role: 'status', hidden: true });
  }

  fillVoices() {
    const voices = this.voices ?? [];
    const selected = this.voice?.voiceName;
    const hint = HAS_NATURAL_VOICES && !voices.some(isNatural)
      ? h('p.meta', 'Chrome natural voices: open any page in Reading mode once to enable') : null;
    fill(this.list, voices.map(({ voiceName, lang }) => h('button', {
      type: 'button', 'aria-pressed': String(selected === voiceName),
      onclick: () => {
        this.set('voice', voiceName);
        this.menu.hidePopover();
        this.voiceButton.focus();
      },
    }, h('span.tool-icon', { innerHTML: ICONS.check }), voiceName, h('span.meta', lang ?? ''))), hint);
  }

  refresh() {
    const voice = this.voice;
    const { rate } = this.settings;
    const speed = rate.toFixed(1) + '×';
    this.slower.disabled = rate <= RATES.least;
    this.faster.disabled = rate >= RATES.most;
    this.reset.textContent = speed;
    this.reset.setAttribute('aria-label', `Speed ${speed}, click to reset to 1×`);
    this.voiceButton.title = `Voice and speed: ${voice?.voiceName ?? 'No voice'}, ${speed}`;
    this.voiceButton.setAttribute('aria-label', this.voiceButton.title);
    const name = voice?.voiceName.replace(/ \(Natural\)$/, '') ?? 'Voice';
    fill(this.voiceButton, h('span.voice-name', name), h('span.meta', speed), h('span.tool-icon', { innerHTML: ICONS.chevron }));
    this.playButton.disabled = !voice || !this.blocks.length;
    this.playButton.title = this.playing ? 'Pause' : 'Read aloud';
    this.playButton.setAttribute('aria-label', this.playButton.title);
    this.playButton.querySelector('.tool-icon').innerHTML = this.playing ? ICONS.pause : ICONS.play;
    this.status.textContent = this.note || (voice || !this.voices ? '' : 'No local voices available in Chrome');
    this.status.hidden = !this.open || !this.status.textContent;
  }
}
