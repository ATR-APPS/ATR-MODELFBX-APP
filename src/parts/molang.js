// Formulas of Blockbench keyframes, such as "math.sin(query.anim_time * 360) * 5". Angles are in degrees

const DEGREES = Math.PI / 180;
const FUNCTIONS = {
  sin: (x) => Math.sin(x * DEGREES),
  cos: (x) => Math.cos(x * DEGREES),
  asin: (x) => Math.asin(x) / DEGREES,
  acos: (x) => Math.acos(x) / DEGREES,
  atan: (x) => Math.atan(x) / DEGREES,
  atan2: (y, x) => Math.atan2(y, x) / DEGREES,
  abs: Math.abs,
  ceil: Math.ceil,
  floor: Math.floor,
  round: Math.round,
  trunc: Math.trunc,
  sqrt: Math.sqrt,
  exp: Math.exp,
  ln: Math.log,
  pow: Math.pow,
  min: Math.min,
  max: Math.max,
  mod: (a, b) => a % b,
  clamp: (x, min, max) => Math.min(max, Math.max(min, x)),
  lerp: (a, b, t) => a + (b - a) * t,
};

// Returns a function of the time in seconds, or null when the formula uses something unknown.
// variables: formulas of the names that the model defines
export function readMolang(text, variables = new Map()) {
  const tokens = String(text).toLowerCase().match(/\d+\.?\d*(?:e[-+]?\d+)?|\.\d+|[a-z_][\w.]*|\S/g) || [];
  let at = 0;
  const take = (token) => tokens[at] === token && Boolean(++at);
  const expect = (token) => { if (!take(token)) throw new Error('syntax'); };

  function factor() {
    if (take('-')) {
      const value = factor();
      return (time) => -value(time);
    }
    if (take('+')) return factor();
    if (take('(')) {
      const value = sum();
      expect(')');
      return value;
    }
    const token = tokens[at++] || '';
    if (/^[\d.]/.test(token)) {
      const number = Number(token);
      return () => number;
    }
    if (/^(q|query)\.(anim_time|life_time)$/.test(token)) return (time) => time;
    if (variables.has(token)) return variables.get(token);
    if (token === 'math.pi') return () => Math.PI;
    const name = token.replace(/^math\./, '');
    if (name === token || !Object.hasOwn(FUNCTIONS, name)) throw new Error('unknown');
    expect('(');
    const values = [];
    do values.push(sum()); while (take(','));
    expect(')');
    return (time) => FUNCTIONS[name](...values.map((value) => value(time)));
  }
  function chain(next, operators) {
    let left = next();
    while (Object.hasOwn(operators, tokens[at] ?? '')) {
      const run = operators[tokens[at++]];
      const [a, b] = [left, next()];
      left = (time) => run(a(time), b(time));
    }
    return left;
  }
  const product = () => chain(factor, { '*': (a, b) => a * b, '/': (a, b) => a / b });
  const sum = () => chain(product, { '+': (a, b) => a + b, '-': (a, b) => a - b });

  try {
    const value = sum();
    return at === tokens.length ? value : null;
  } catch {
    return null;
  }
}
