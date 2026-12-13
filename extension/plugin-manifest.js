// Chrome-extension plugin manifest validation and option resolution.
// Alongside the engine's `metadata` and `render` exports, a plugin may export
// an optional `chrome` manifest specifying:
// - `group`: target Export group ID (one of `EXPORT_GROUPS`).
// - `action`: button label when exporting this format alone.
// - `options`: user-configurable option groups rendered in Export, persisted
//   by the extension, and passed via `require("readknit-chrome").options`:
//
//   options: [{ group: 'Passages', fields: [
//     { name: 'max_tokens', desc: 'Max tokens', required: true, type: { number: { min: 1, default: 512 } } },
//   ] }]
//
// Each field's `name` is the option key passed to the plugin, `desc` is the
// UI label, and `type` selects one of `TYPES` with its constraints.

import { EXPORT_GROUPS } from './exports.js';

/** Valid option field key pattern. */
const NAME = /^[a-z][a-z0-9_]*$/;

/** Default tokenizer option value representing the built-in heuristic estimate. */
export const APPROXIMATE = 'heuristic';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Ensures `given` is a plain object containing only `keys`; throws otherwise. */
function only(given, keys, what) {
  if (!isObject(given)) {
    throw new Error(`${what} must be an object`);
  }
  const other = Object.keys(given).find((key) => !keys.includes(key));
  if (other !== undefined) {
    throw new Error(`${what} does not recognize ${JSON.stringify(other)}`);
  }
  return given;
}

/** Returns `value` if it is an integer or undefined; otherwise throws. */
function whole(value, what) {
  if (value !== undefined && !Number.isInteger(value)) {
    throw new Error(`${what} must be a whole number`);
  }
  return value;
}

/** Returns `value` if it is a string or undefined; otherwise throws. */
function text(value, what) {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`${what} must be a string`);
  }
  return value;
}

/** Supported option field types:
 * - `declares`: allowed schema properties.
 * - `check`: validates schema constraints and throws on invalid definitions.
 * - `value`: coerces and validates a user-supplied value, throwing a UI error on failure. */
const TYPES = {
  number: {
    declares: ['min', 'max', 'default'],
    check({ min, max, default: preset }, what) {
      whole(min, `${what}'s min`);
      whole(max, `${what}'s max`);
      whole(preset, `${what}'s default`);
      if (min !== undefined && max !== undefined && min > max) {
        throw new Error(`${what}'s min cannot be greater than its max`);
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
        throw new Error(`${what}'s minLength cannot be greater than its maxLength`);
      }
    },
    value({ minLength, maxLength }, set) {
      const string = String(set);
      if (minLength !== undefined && string.length < minLength) {
        throw new Error(`must be at least ${minLength} ${minLength === 1 ? 'character' : 'characters'}`);
      }
      if (maxLength !== undefined && string.length > maxLength) {
        throw new Error(`must be at most ${maxLength} ${maxLength === 1 ? 'character' : 'characters'}`);
      }
      return string;
    },
  },
  bool: {
    declares: ['default'],
    check({ default: preset }, what) {
      if (preset !== undefined && typeof preset !== 'boolean') {
        throw new Error(`${what}'s default must be true or false`);
      }
    },
    value: (declared, set) => Boolean(set),
  },
  // Tokenizer managed by `tokenizers.js` (preset ID, Hugging Face org/model, or
  // download URL). Resolved to `{ name, format, bytes }` at export time, or null
  // when using the built-in heuristic estimate.
  tokenizer: {
    declares: ['default'],
    check({ default: preset }, what) {
      text(preset, `${what}'s default`);
    },
    value: (declared, set) => String(set).trim() || APPROXIMATE,
  },
};

/** Returns `[typeName, typeConfig]` for option `field`. */
export function typeOf(field) {
  const [[type, declared]] = Object.entries(field.type);
  return [type, declared];
}

function checkField(field, names) {
  only(field, ['name', 'desc', 'required', 'type'], 'An option');
  if (typeof field.name !== 'string' || !NAME.test(field.name)) {
    throw new Error(`Invalid option name ${JSON.stringify(field.name)}: use lowercase letters, digits, and underscores, starting with a letter`);
  }
  const what = `Option "${field.name}"`;
  if (names.has(field.name)) {
    throw new Error(`Duplicate option name ${JSON.stringify(field.name)}`);
  }
  names.add(field.name);
  if (typeof field.desc !== 'string' || !field.desc.trim()) {
    throw new Error(`${what} is missing a description (desc)`);
  }
  if (field.required !== undefined && typeof field.required !== 'boolean') {
    throw new Error(`${what}'s required property must be true or false`);
  }
  const types = isObject(field.type) ? Object.keys(field.type) : [];
  if (types.length !== 1 || !Object.hasOwn(TYPES, types[0])) {
    throw new Error(`${what}'s type must be one of ${Object.keys(TYPES).join(', ')}`);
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

/** Validates a plugin's optional `chrome` manifest and returns normalized
 * `{ group, action, options }`, throwing on schema errors. */
export function checkManifest(given) {
  const { group = null, action = null, options = [] } = only(given ?? {}, ['group', 'action', 'options'], 'The plugin\'s chrome manifest');
  if (group !== null && !EXPORT_GROUPS.some((each) => each.id === group)) {
    throw new Error(`The plugin's group must be one of ${EXPORT_GROUPS.map((each) => each.id).join(', ')}`);
  }
  if (action !== null && (typeof action !== 'string' || !action.trim())) {
    throw new Error('The plugin\'s action must be a non-empty string');
  }
  if (!Array.isArray(options)) {
    throw new Error('The plugin\'s options must be an array');
  }
  const names = new Set();
  for (const each of options) {
    only(each, ['group', 'fields'], 'An option group');
    text(each.group, 'An option group\'s heading');
    if (!Array.isArray(each.fields)) {
      throw new Error('Each option group must include a fields array');
    }
    each.fields.forEach((field) => checkField(field, names));
  }
  return { group, action, options };
}

/** Flattens all option fields declared in `manifest`, in order. */
export const fieldsOf = (manifest) => manifest.options.flatMap((group) => group.fields);

/** Returns the names of all tokenizer-type options declared in `manifest`. */
export const tokenizersOf = (manifest) => fieldsOf(manifest).filter((field) => typeOf(field)[0] === 'tokenizer').map((field) => field.name);

/** Resolves and validates user input `set` for `field`, falling back to the
 * declared default when empty. Returns undefined for unset optional number or
 * string fields (`bool` defaults to false; `tokenizer` defaults to `APPROXIMATE`).
 * Throws a user-facing validation error if invalid. */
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

/** Resolves all manifest-declared options against stored values `set`, applying
 * defaults and throwing on any invalid value. */
export function optionsOf(manifest, set = {}) {
  return Object.fromEntries(fieldsOf(manifest)
    .map((field) => [field.name, valueOf(field, set[field.name])])
    .filter(([, value]) => value !== undefined));
}

/** Returns a copy of `set` with all tokenizer options switched to `APPROXIMATE`
 * so export can proceed offline without downloading a tokenizer. */
export function countingApproximately(manifest, set = {}) {
  return { ...set, ...Object.fromEntries(tokenizersOf(manifest).map((name) => [name, APPROXIMATE])) };
}
