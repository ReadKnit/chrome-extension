// A plugin's manifest: what a plugin declares for this extension. It is the
// `chrome` object that the plugin's script exports next to the `metadata`
// and `render` of the engine's contract. The manifest is not part of that
// contract (PLUGINS.md). It specifies:
// - `group`: the group in which Export lists the format, one of
//   `EXPORT_GROUPS`.
// - `action`: the label of the button that exports this format alone.
// - `options`: the options the user sets for the plugin. Export shows them.
//   The extension stores them for the plugin and passes them to it when it
//   renders (`require("readknit-chrome").options`):
//
//   options: [{ group: 'Passages', fields: [
//     { name: 'max_tokens', desc: 'Max tokens', required: true, type: { number: { min: 1, default: 512 } } },
//   ] }]
//
// A field's `name` is the key the plugin reads its value by. Its `desc` is
// the label the user reads. Its `type` is one of `TYPES`, with the
// properties declared for that type.

import { EXPORT_GROUPS } from './exports.js';

/** The pattern of a field's name, the key the plugin reads its value by. */
const NAME = /^[a-z][a-z0-9_]*$/;

/** The value of a tokenizer option until a tokenizer is chosen: the estimate. */
export const APPROXIMATE = 'heuristic';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Returns `given` if it is an object with no keys other than `keys`.
 * Otherwise throws an error that names the invalid key. */
function only(given, keys, what) {
  if (!isObject(given)) {
    throw new Error(`${what} is no object`);
  }
  const other = Object.keys(given).find((key) => !keys.includes(key));
  if (other !== undefined) {
    throw new Error(`${what} has no ${JSON.stringify(other)}`);
  }
  return given;
}

/** Returns `value` if it is an integer or undefined. Otherwise throws. */
function whole(value, what) {
  if (value !== undefined && !Number.isInteger(value)) {
    throw new Error(`${what} is no whole number`);
  }
  return value;
}

/** Returns `value` if it is a string or undefined. Otherwise throws. */
function text(value, what) {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`${what} is no text`);
  }
  return value;
}

/** The types of a field. Each type has:
 * - `declares`: the properties a manifest may declare for it.
 * - `check`: validates the declared properties, and throws what is wrong.
 * - `value`: returns `set` as a value of the type, or throws a user-facing
 *   reason why it is not one. */
const TYPES = {
  number: {
    declares: ['min', 'max', 'default'],
    check({ min, max, default: preset }, what) {
      whole(min, `${what}'s min`);
      whole(max, `${what}'s max`);
      whole(preset, `${what}'s default`);
      if (min !== undefined && max !== undefined && min > max) {
        throw new Error(`${what}'s min is over its max`);
      }
    },
    value({ min, max }, set) {
      const number = typeof set === 'string' && set.trim() !== '' ? Number(set) : set;
      if (!Number.isInteger(number)) {
        throw new Error('must be a whole number');
      }
      if (min !== undefined && number < min) {
        throw new Error(`must be at least ${min}`);
      }
      if (max !== undefined && number > max) {
        throw new Error(`must be at most ${max}`);
      }
      return number;
    },
  },
  string: {
    declares: ['minLength', 'maxLength', 'default'],
    check({ minLength, maxLength, default: preset }, what) {
      whole(minLength, `${what}'s minLength`);
      whole(maxLength, `${what}'s maxLength`);
      text(preset, `${what}'s default`);
      if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
        throw new Error(`${what}'s minLength is over its maxLength`);
      }
    },
    value({ minLength, maxLength }, set) {
      const string = String(set);
      if (minLength !== undefined && string.length < minLength) {
        throw new Error(`must be at least ${minLength} characters`);
      }
      if (maxLength !== undefined && string.length > maxLength) {
        throw new Error(`must be at most ${maxLength} characters`);
      }
      return string;
    },
  },
  bool: {
    declares: ['default'],
    check({ default: preset }, what) {
      if (preset !== undefined && typeof preset !== 'boolean') {
        throw new Error(`${what}'s default is neither true nor false`);
      }
    },
    value: (declared, set) => Boolean(set),
  },
  // A tokenizer from those the extension lists and downloads (tokenizers.js).
  // It is set by its id or by its download URL. The plugin receives the
  // tokenizer itself, `{name, format, bytes}`, or null for the estimate.
  tokenizer: {
    declares: ['default'],
    check({ default: preset }, what) {
      text(preset, `${what}'s default`);
    },
    value: (declared, set) => String(set).trim() || APPROXIMATE,
  },
};

/** Returns the type of `field` and the properties the field declares for
 * it: `[type, declared]`. */
export function typeOf(field) {
  const [[type, declared]] = Object.entries(field.type);
  return [type, declared];
}

function checkField(field, names) {
  only(field, ['name', 'desc', 'required', 'type'], 'An option');
  if (typeof field.name !== 'string' || !NAME.test(field.name)) {
    throw new Error(`${JSON.stringify(field.name)} is no option's name: lowercase letters, digits and _, starting with a letter`);
  }
  const what = `The option ${field.name}`;
  if (names.has(field.name)) {
    throw new Error(`${what} is declared twice`);
  }
  names.add(field.name);
  if (typeof field.desc !== 'string' || !field.desc.trim()) {
    throw new Error(`${what} has no desc`);
  }
  if (field.required !== undefined && typeof field.required !== 'boolean') {
    throw new Error(`${what}'s required is neither true nor false`);
  }
  const types = isObject(field.type) ? Object.keys(field.type) : [];
  if (types.length !== 1 || !Object.hasOwn(TYPES, types[0])) {
    throw new Error(`${what}'s type is not one of ${Object.keys(TYPES).join(', ')}`);
  }
  const [type, declared] = typeOf(field);
  TYPES[type].check(only(declared, TYPES[type].declares, `${what}'s ${type}`), what);
  if (declared.default !== undefined && type !== 'tokenizer') {
    try {
      TYPES[type].value(declared, declared.default);
    } catch (error) {
      throw new Error(`${what}'s default ${error.message}`);
    }
  }
}

/** Validates the manifest `given` (a plugin's `chrome`, or nothing for a
 * plugin that exports none). Returns `{ group, action, options }`, where
 * `group` and `action` are null if the manifest names none. Throws what is
 * wrong with the manifest. */
export function checkManifest(given) {
  const { group = null, action = null, options = [] } = only(given ?? {}, ['group', 'action', 'options'], 'The plugin\'s chrome');
  if (group !== null && !EXPORT_GROUPS.some((each) => each.id === group)) {
    throw new Error(`The plugin's group is not one of ${EXPORT_GROUPS.map((each) => each.id).join(', ')}`);
  }
  if (action !== null && (typeof action !== 'string' || !action.trim())) {
    throw new Error('The plugin\'s action is no text');
  }
  if (!Array.isArray(options)) {
    throw new Error('The plugin\'s options are no list');
  }
  const names = new Set();
  for (const each of options) {
    only(each, ['group', 'fields'], 'A group of options');
    text(each.group, 'A group of options\' name');
    if (!Array.isArray(each.fields)) {
      throw new Error('A group of options has no fields');
    }
    each.fields.forEach((field) => checkField(field, names));
  }
  return { group, action, options };
}

/** Returns the fields of the options of `manifest`, in order. */
export const fieldsOf = (manifest) => manifest.options.flatMap((group) => group.fields);

/** Returns the names of the options of `manifest` that are tokenizers. */
export const tokenizersOf = (manifest) => fieldsOf(manifest).filter((field) => typeOf(field)[0] === 'tokenizer').map((field) => field.name);

/** Returns `set` as a value of `field`. `set` is what the user set. When it
 * is empty (not set, or nothing typed), the field's declared default is
 * used. Returns undefined for a field that has no value and is not
 * required. Throws a user-facing reason why `set` is not a valid value of
 * the field. */
export function valueOf(field, set) {
  const [type, declared] = typeOf(field);
  const given = set === undefined || set === null || set === '' ? declared.default : set;
  if (given === undefined && type !== 'bool' && type !== 'tokenizer') {
    if (field.required) {
      throw new Error(`${field.desc} is required`);
    }
    return undefined;
  }
  try {
    return TYPES[type].value(declared, given ?? '');
  } catch (error) {
    throw new Error(`${field.desc} ${error.message}`);
  }
}

/** Returns the options that `manifest` declares, with the values in `set`
 * (`{[name]: value}`, as stored for the plugin): each field's value under
 * its name. A field that is not set has its declared default. Throws the
 * reason a value is not valid for its field. */
export function optionsOf(manifest, set = {}) {
  return Object.fromEntries(fieldsOf(manifest)
    .map((field) => [field.name, valueOf(field, set[field.name])])
    .filter(([, value]) => value !== undefined));
}

/** Returns `set`, the values set for the options of `manifest`, with the
 * estimate for every tokenizer option. The result needs no tokenizer
 * download. */
export function countingApproximately(manifest, set = {}) {
  return { ...set, ...Object.fromEntries(tokenizersOf(manifest).map((name) => [name, APPROXIMATE])) };
}
