// Speak reads the chapter shown aloud, with one of the computer's voices,
// starting from the reader's position. It reads a sentence at a time, marks
// the paragraph being read in the preview and keeps it in view. It then
// continues with the next chapter, to the end of the book. A bar under the
// preview pauses and resumes it, moves a paragraph back or forward, and
// selects the voice and its speed, which apply to every book.
//
// The voices are Chrome's (`chrome.tts`): the system's voices, and Chrome's
// own natural voices. The natural voices become available once Reading mode
// has been opened since Chrome started, and are offered first. Only voices
// that run on the computer are offered. Chrome's online voices send the
// text they read to Google, and ReadKnit sends nothing to anyone.

import { h, fill } from './dom.js';
import { ICONS, toolButton } from './icons.js';

const KEY = 'speech';
const RATES = { least: 0.5, most: 2, step: 0.1 };
/** The elements of a chapter that are read, a block at a time. Only the innermost matching element is read */
const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dt, dd, figcaption, th, td';
/** The elements that are not read: the chapter's source, and code */
const SKIPPED = '.source_host, .credits, pre, script, style';

/** The CSS of the paragraph being read in the preview. */
export const SPEAKING_CSS = '.readknit-speaking { background: rgb(10 100 216 / 0.14); border-radius: 3px; box-shadow: 0 0 0 4px rgb(10 100 216 / 0.14); }';

/** Returns the blocks of `document` that are read aloud, each with its text. */
function blocksOf(document) {
  if (!document?.body) {
    return [];
  }
  return [...document.body.querySelectorAll(BLOCKS)]
    .filter((element) => !element.closest(SKIPPED) && !element.querySelector(BLOCKS))
    .map((element) => ({ element, text: element.innerText.replace(/\s+/g, ' ').trim() }))
    .filter(({ text }) => /[\p{L}\p{N}]/u.test(text));
}

/** Returns the sentences of `text`, split by the rules of `lang`. A
 * sentence with no word in it (a heading's number, "4.2.") is joined to
 * the one that follows. */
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

/** The id of the extension that provides Chrome's natural voices ("Google
 * US English 1 (Natural)") */
const NATURAL_VOICES = 'gjjabgpgjpampikjhjpfhneeoapjbjaf';
const isNatural = (voice) => voice.extensionId === NATURAL_VOICES || /\(Natural\)$/.test(voice.voiceName);

/** Whether this browser is Google Chrome on a desktop computer, which has its own natural voices. */
const HAS_NATURAL_VOICES = Boolean(navigator.userAgentData?.brands.some(({ brand }) => brand === 'Google Chrome')) && !/\bCrOS\b/.test(navigator.userAgent);

/** Returns a quality score for a voice: Chrome's natural voices first, then
 * the system's best voices, judging by their names. */
const quality = (voice) => (isNatural(voice) ? 3 : /premium/i.test(voice.voiceName) ? 2 : /enhanced/i.test(voice.voiceName) ? 1 : 0);

export class Speech {
  /** `lang` is the book's language. `next()` opens the next chapter when
   * this one has been read, and returns whether there is one. `changed()` is
   * called when Speak opens or closes. `signal` stops it listening for
   * voices. */
  constructor({ lang, next, changed, signal }) {
    this.lang = lang || '';
    this.next = next;
    this.changed = changed;
    this.settings = { voice: null, rate: 1, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    /** Whether Speak is open: reading, or paused */
    this.open = false;
    this.playing = false;
    /** The chapter's blocks, the index of the one being read, and the sentence in it */
    this.blocks = [];
    this.block = 0;
    this.sentence = 0;
    this.chapter = null;
    /** Whether the next chapter is read from its top once it is shown */
    this.continuing = false;
    /** The number of the current utterance. Events from earlier utterances are stale and ignored */
    this.turn = 0;
    this.note = '';
    /** Chrome's voices, as it last reported them */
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

  /** The computer's voices: those in the book's language first, then the
   * better ones, then in Chrome's order (the system's default voice first). */
  get voices() {
    const lang = this.lang.toLowerCase().split('-')[0];
    const speaks = (voice) => Number(Boolean(lang) && Boolean(voice.lang?.toLowerCase().startsWith(lang)));
    return this.chromeVoices
      .filter((voice) => !voice.remote && voice.voiceName)
      .sort((a, b) => speaks(b) - speaks(a) || quality(b) - quality(a));
  }

  /** The selected voice, or otherwise the best available. */
  get voice() {
    const voices = this.voices;
    return voices.find((voice) => voice.voiceName === this.settings.voice) ?? voices[0] ?? null;
  }

  set(name, value) {
    this.settings[name] = value;
    localStorage.setItem(KEY, JSON.stringify(this.settings));
    // Say the current sentence again, with the new settings.
    if (this.playing) {
      this.speak();
    }
    this.refresh();
  }

  /** Opens Speak on `document`, chapter `chapter`, and reads from the first
   * block in view. */
  start(document, chapter) {
    this.open = true;
    this.element.hidden = false;
    this.load(document, chapter);
    this.play();
    this.changed();
  }

  /** Handles chapter `chapter` being shown, in `document`. If Speak was
   * reading, it continues from the first block in view, or from its previous
   * position when the same chapter was laid out again. If it was paused, it
   * stays paused there. */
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

  /** Loads `document`, to read it from its first block in view. */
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
    // After reading to the end, start again from the top.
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

  /** Closes Speak. */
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

  /** Moves one block back (`-1`) or forward (`1`), to the start of that block. */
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

  /** Stops the current utterance, so that its later events are ignored. */
  silence() {
    this.turn += 1;
    chrome.tts.stop();
  }

  /** Says the current sentence, then the next ones, to the end of the chapter. */
  speak() {
    this.silence();
    const block = this.blocks[this.block];
    if (!block) {
      // The chapter has been read. The next one is read once it is shown.
      this.playing = false;
      this.unmark();
      this.continuing = this.next();
      this.note = this.continuing ? '' : 'Read to the end of the book';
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
          failed(event.errorMessage ?? 'the voice stopped');
        }
      },
    }).catch((error) => failed(error.message));
  }

  /** Marks the block being read, and scrolls it into view if it is not visible. */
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
        title: 'The voice, of the ones on this computer',
        disabled: !voices.length,
        onchange: (event) => this.set('voice', event.target.value),
      }, voices.length
        ? voices.map((each) => h('option', { value: each.voiceName, selected: each === voice }, `${each.voiceName} (${each.lang})`))
        : h('option', {}, 'No voice on this computer'),
      // A hint about Chrome's natural voices, shown until Reading mode enables them.
      HAS_NATURAL_VOICES && !voices.some(isNatural) ? h('optgroup', { label: 'Chrome\'s natural voices: open any page in Reading mode once' }) : null),
      h('div.tool-group.size',
        toolButton({ name: 'Slower', icon: ICONS.minus, disabled: rate <= RATES.least, onclick: () => rated(-RATES.step) }),
        h('button.tool.size-value', { type: 'button', title: 'Speed: back to 1×', 'aria-label': `Speed ${rate}×, back to 1×`, onclick: () => this.set('rate', 1) }, `${rate.toFixed(1)}×`),
        toolButton({ name: 'Faster', icon: ICONS.plus, disabled: rate >= RATES.most, onclick: () => rated(RATES.step) })),
      h('span.bar-note', { title: at ? 'The paragraph being read, of the chapter\'s' : null },
        this.note || (voices.length ? at : 'Chrome has no voice on this computer to read with')),
      h('div.tool-group.bar-close', toolButton({ name: 'Stop speaking', icon: ICONS.close, onclick: () => this.stop() })));
  }
}
