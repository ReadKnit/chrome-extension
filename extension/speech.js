import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';

const KEY = 'speech';
const RATES = { least: 0.5, most: 2, step: 0.1 };
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd, figcaption, th, td';
const SKIPPED = '.source_host, .credits, pre, script, style';

export const SPEAKING_CSS = '.readknit-speaking { background: rgb(10 100 216 / 0.14); border-radius: 3px; box-shadow: 0 0 0 4px rgb(10 100 216 / 0.14); }';

function blocksOf(document) {
  if (!document?.body) {
    return [];
  }
  return [...document.body.querySelectorAll(BLOCKS)]
    .filter((element) => !element.closest(SKIPPED) && !element.querySelector(BLOCKS))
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
    this.chromeVoices = [];
    this.element = h('div.speech-bar', { role: 'toolbar', 'aria-label': 'Speech', hidden: true });
    this.voicesChanged = () => this.loadVoices();
  }

  async loadVoices() {
    this.chromeVoices = await chrome.tts.getVoices();
    this.refresh();
  }

  get voices() {
    const lang = this.lang.toLowerCase().split('-')[0];
    const speaks = (voice) => Number(Boolean(lang) && Boolean(voice.lang?.toLowerCase().startsWith(lang)));
    return this.chromeVoices
      .filter((voice) => !voice.remote && voice.voiceName)
      .sort((a, b) => speaks(b) - speaks(a) || quality(b) - quality(a));
  }

  get voice() {
    const voices = this.voices;
    return voices.find((voice) => voice.voiceName === this.settings.voice) ?? voices[0] ?? null;
  }

  set(name, value) {
    this.settings[name] = value;
    localStorage.setItem(KEY, JSON.stringify(this.settings));
    if (this.playing) {
      this.speak();
    }
    this.refresh();
  }

  async start(document, chapter) {
    this.open = true;
    this.element.hidden = false;
    this.load(document, chapter);
    this.changed();
    // Asking Chrome for system voices can stall other browser requests.
    chrome.tts.onVoicesChanged.addListener(this.voicesChanged);
    const turn = this.turn;
    await this.loadVoices();
    if (this.open && this.turn === turn) this.play();
  }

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

  stop() {
    if (!this.open) {
      return;
    }
    chrome.tts.onVoicesChanged.removeListener(this.voicesChanged);
    this.playing = false;
    this.continuing = false;
    this.silence();
    this.unmark();
    this.open = false;
    this.element.hidden = true;
    this.changed();
  }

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
