// Read-aloud playback (Speak) for chapter previews. Reads one sentence at a
// time from the current scroll position using local `chrome.tts` voices,
// highlights and scrolls the active paragraph, and advances automatically to
// the next chapter. Controls live in a toolbar beneath the preview; selected
// voice and playback speed persist across all books.
//
// Only local on-device voices (system voices and Chrome's local natural voices,
// unlocked once Reading mode is opened) are offered. Online cloud voices are
// filtered out so chapter text is never sent to external servers.

import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';

const KEY = 'speech';
const RATES = { least: 0.5, most: 2, step: 0.1 };
/** Leaf text-block selector for read-aloud traversal. */
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd, figcaption, th, td';
/** Elements excluded from read-aloud (source attribution, credits, code, scripts). */
const SKIPPED = '.source_host, .credits, pre, script, style';

/** Highlight style injected into the preview iframe for the active paragraph. */
export const SPEAKING_CSS = '.readknit-speaking { background: rgb(10 100 216 / 0.14); border-radius: 3px; box-shadow: 0 0 0 4px rgb(10 100 216 / 0.14); }';

/** Collects readable leaf blocks and their normalized text from `document`. */
function blocksOf(document) {
  if (!document?.body) {
    return [];
  }
  return [...document.body.querySelectorAll(BLOCKS)]
    .filter((element) => !element.closest(SKIPPED) && !element.querySelector(BLOCKS))
    .map((element) => ({ element, text: element.innerText.replace(/\s+/g, ' ').trim() }))
    .filter(({ text }) => /[\p{L}\p{N}]/u.test(text));
}

/** Splits `text` into sentences for `lang`, merging bare numeric prefixes
 * (such as heading numbers like "4.2.") into the following sentence. */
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

/** Extension ID providing Chrome's local natural voices ("Google US English 1 (Natural)"). */
const NATURAL_VOICES = 'gjjabgpgjpampikjhjpfhneeoapjbjaf';
const isNatural = (voice) => voice.extensionId === NATURAL_VOICES || /\(Natural\)$/.test(voice.voiceName);

/** True on desktop Google Chrome (non-ChromeOS), where local natural voices are available. */
const HAS_NATURAL_VOICES = Boolean(navigator.userAgentData?.brands.some(({ brand }) => brand === 'Google Chrome')) && !/\bCrOS\b/.test(navigator.userAgent);

/** Ranks voice quality: Chrome natural voices > Premium > Enhanced > standard. */
const quality = (voice) => (isNatural(voice) ? 3 : /premium/i.test(voice.voiceName) ? 2 : /enhanced/i.test(voice.voiceName) ? 1 : 0);

export class Speech {
  /** Configures Speak for a book. `next()` advances to the next chapter and
   * returns true if one exists; `changed()` notifies toolbar state changes;
   * `signal` unregisters the `onVoicesChanged` listener on teardown. */
  constructor({ lang, next, changed, signal }) {
    this.lang = lang || '';
    this.next = next;
    this.changed = changed;
    this.settings = { voice: null, rate: 1, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    /** True while the Speak toolbar is visible (playing or paused). */
    this.open = false;
    this.playing = false;
    /** Active chapter's readable blocks and current playback cursor. */
    this.blocks = [];
    this.block = 0;
    this.sentence = 0;
    this.chapter = null;
    /** True when advancing into the next chapter so playback resumes at the top. */
    this.continuing = false;
    /** Monotonic utterance generation used to ignore stale `chrome.tts` events. */
    this.turn = 0;
    this.note = '';
    /** Cached list of voices reported by `chrome.tts.getVoices()`. */
    this.chromeVoices = [];
    this.element = h('div.speech-bar', { role: 'toolbar', 'aria-label': 'Speech', hidden: true });
    const told = () => this.loadVoices();
    chrome.tts.onVoicesChanged.addListener(told);
    signal.addEventListener('abort', () => chrome.tts.onVoicesChanged.removeListener(told));
    this.loadVoices();
  }

  async loadVoices() {
    this.chromeVoices = await chrome.tts.getVoices();
    this.refresh();
  }

  /** Available local voices sorted by book language match, quality tier, then
   * Chrome's default order. */
  get voices() {
    const lang = this.lang.toLowerCase().split('-')[0];
    const speaks = (voice) => Number(Boolean(lang) && Boolean(voice.lang?.toLowerCase().startsWith(lang)));
    return this.chromeVoices
      .filter((voice) => !voice.remote && voice.voiceName)
      .sort((a, b) => speaks(b) - speaks(a) || quality(b) - quality(a));
  }

  /** Saved preferred voice if available, else the top-ranked local voice. */
  get voice() {
    const voices = this.voices;
    return voices.find((voice) => voice.voiceName === this.settings.voice) ?? voices[0] ?? null;
  }

  set(name, value) {
    this.settings[name] = value;
    localStorage.setItem(KEY, JSON.stringify(this.settings));
    // Replay the current sentence immediately with the updated voice or speed.
    if (this.playing) {
      this.speak();
    }
    this.refresh();
  }

  /** Opens Speak for `chapter` and begins reading from the first visible block. */
  start(document, chapter) {
    this.open = true;
    this.element.hidden = false;
    this.load(document, chapter);
    this.play();
    this.changed();
  }

  /** Updates Speak when a chapter iframe finishes loading. Resumes from the
   * previous cursor if the same chapter re-rendered, or starts from the first
   * visible block on navigation. */
  shown(document, chapter) {
    if (!this.open) {
      return;
    }
    const same = chapter === this.chapter;
    const { block, sentence } = this;
    const playing = this.playing || this.continuing;
    this.continuing = false;
    this.silence();
    this.load(document, chapter);
    if (same) {
      this.block = Math.min(block, Math.max(0, this.blocks.length - 1));
      this.sentence = sentence;
    }
    if (playing) {
      this.play();
    } else {
      this.mark();
      this.refresh();
    }
  }

  /** Indexes readable blocks in `document` starting at the first visible block. */
  load(document, chapter) {
    this.unmark();
    this.document = document;
    this.chapter = chapter;
    this.blocks = blocksOf(document);
    this.block = Math.max(0, this.blocks.findIndex(({ element }) => element.getBoundingClientRect().bottom > 0));
    this.sentence = 0;
    this.note = '';
  }

  play() {
    if (!this.voice) {
      return;
    }
    // Restart from the top of the chapter after reaching the end.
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
    this.silence();
    this.refresh();
  }

  /** Stops playback and hides the Speak bar. */
  stop() {
    if (!this.open) {
      return;
    }
    this.playing = false;
    this.continuing = false;
    this.silence();
    this.unmark();
    this.open = false;
    this.element.hidden = true;
    this.changed();
  }

  /** Jumps to the start of the previous (`-1`) or next (`1`) block. */
  skip(by) {
    this.block = Math.min(Math.max(0, this.block + by), Math.max(0, this.blocks.length - 1));
    this.sentence = 0;
    if (this.playing) {
      this.speak();
    } else {
      this.mark();
    }
    this.refresh();
  }

  /** Cancels the current utterance and increments `turn` to ignore trailing events. */
  silence() {
    this.turn += 1;
    chrome.tts.stop();
  }

  /** Speaks the current sentence and chains sequentially through the chapter. */
  speak() {
    this.silence();
    const block = this.blocks[this.block];
    if (!block) {
      // Finished this chapter; advance to the next if available.
      this.playing = false;
      this.unmark();
      this.continuing = this.next();
      this.note = this.continuing ? '' : 'Reached the end of the book.';
      this.refresh();
      return;
    }
    const sentences = sentencesOf(block.text, this.lang);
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
          this.speak();
        } else if (event.type === 'error') {
          failed(event.errorMessage ?? 'speech playback stopped');
        }
      },
    }).catch((error) => failed(error.message));
  }

  /** Highlights the active block and scrolls it into view if off-screen. */
  mark() {
    const element = this.blocks[this.block]?.element;
    if (!element || element.classList.contains('readknit-speaking')) {
      return;
    }
    this.unmark();
    element.classList.add('readknit-speaking');
    const { top, bottom } = element.getBoundingClientRect();
    if (top < 0 || bottom > element.ownerDocument.defaultView.innerHeight) {
      element.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }

  unmark() {
    this.document?.querySelectorAll('.readknit-speaking').forEach((element) => element.classList.remove('readknit-speaking'));
  }

  refresh() {
    const voices = this.voices;
    const voice = this.voice;
    const { rate } = this.settings;
    const rated = (by) => this.set('rate', Math.round(Math.min(RATES.most, Math.max(RATES.least, rate + by)) * 10) / 10);
    const at = this.blocks.length ? `${Math.min(this.block + 1, this.blocks.length)} of ${this.blocks.length}` : '';
    fill(this.element,
      h('div.tool-group',
        toolButton({ name: 'Previous paragraph', icon: ICONS.previous, disabled: !voice || this.block <= 0, onclick: () => this.skip(-1) }),
        this.playing
          ? toolButton({ name: 'Pause', icon: ICONS.pause, onclick: () => this.pause() })
          : toolButton({ name: 'Read aloud', icon: ICONS.play, disabled: !voice || !this.blocks.length, onclick: () => this.play() }),
        toolButton({ name: 'Next paragraph', icon: ICONS.next, disabled: !voice || this.block >= this.blocks.length - 1, onclick: () => this.skip(1) })),
      h('select.voice-select', {
        'aria-label': 'Voice',
        title: 'Local voices available on this computer',
        disabled: !voices.length,
        onchange: (event) => this.set('voice', event.target.value),
      }, voices.length
        ? voices.map((each) => h('option', { value: each.voiceName, selected: each === voice }, `${each.voiceName} (${each.lang})`))
        : h('option', {}, 'No local voices available'),
      // Hint about Chrome's local natural voices, shown until Reading mode enables them.
      HAS_NATURAL_VOICES && !voices.some(isNatural) ? h('optgroup', { label: 'Chrome natural voices: open any page in Reading mode once to enable' }) : null),
      h('div.tool-group.size',
        toolButton({ name: 'Slower', icon: ICONS.minus, disabled: rate <= RATES.least, onclick: () => rated(-RATES.step) }),
        h('button.tool.size-value', { type: 'button', title: 'Reset playback speed to 1×', 'aria-label': `Speed ${rate}×, click to reset to 1×`, onclick: () => this.set('rate', 1) }, `${rate.toFixed(1)}×`),
        toolButton({ name: 'Faster', icon: ICONS.plus, disabled: rate >= RATES.most, onclick: () => rated(RATES.step) })),
      h('span.bar-note', { title: !this.note && voices.length && at ? 'Current paragraph in this chapter' : null },
        this.note || (voices.length ? at : 'No local voices available in Chrome')),
      h('div.tool-group.bar-close', toolButton({ name: 'Stop speaking', icon: ICONS.close, onclick: () => this.stop() })));
  }
}
