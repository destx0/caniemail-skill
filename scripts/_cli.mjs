// Tiny argparse-alike for the Node entry points (no dependencies).
// Supports: positionals (required / optional '?' / '+' / '*'), --flag, --opt value, --opt=value,
// short aliases (-o), unique-prefix abbreviations (--fail -> --fail-on), choices, -h/--help.
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "./_py.mjs";

export class UsageError extends CliError {
  constructor(message) {
    super(message, 2);
  }
}

/**
 * spec = {prog, doc, positionals: [{name, nargs: undefined|'?'|'+'|'*'}],
 *         options: [{name: '--fail-on', alias: '-o', flag: bool, default, choices, type: 'int', required}]}
 */
export function parseArgs(argv, spec) {
  const opts = spec.options || [];
  const res = {};
  const pos = [];
  for (const o of opts) res[key(o.name)] = o.flag ? false : (o.default ?? null);
  const find = (tok) => {
    const exact = opts.find((o) => o.name === tok || o.alias === tok);
    if (exact) return exact;
    if (tok.startsWith("--")) {
      const cands = opts.filter((o) => o.name.startsWith(tok));
      if (cands.length === 1) return cands[0];
      if (cands.length > 1) throw usage(spec, `ambiguous option: ${tok} could match ${cands.map((c) => c.name).join(", ")}`);
    }
    return null;
  };
  let onlyPos = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!onlyPos && a === "--") {
      onlyPos = true;
      continue;
    }
    if (!onlyPos && (a === "-h" || a === "--help")) {
      process.stdout.write(help(spec));
      process.exit(0);
    }
    if (!onlyPos && a.startsWith("-") && a !== "-" && !/^-\d/.test(a)) {
      let name = a;
      let inline = null;
      const eq = a.indexOf("=");
      if (a.startsWith("--") && eq !== -1) {
        name = a.slice(0, eq);
        inline = a.slice(eq + 1);
      }
      const o = find(name);
      if (!o) throw usage(spec, `unrecognized arguments: ${a}`);
      if (o.flag) {
        res[key(o.name)] = true;
        continue;
      }
      let v = inline;
      if (v === null) {
        if (i + 1 >= argv.length) throw usage(spec, `argument ${o.name}: expected one argument`);
        v = argv[++i];
      }
      if (o.choices && !o.choices.includes(v)) {
        throw usage(spec, `argument ${o.name}: invalid choice: '${v}' (choose from ${o.choices.map((c) => `'${c}'`).join(", ")})`);
      }
      if (o.type === "int") {
        if (!/^[+-]?\d+$/.test(v.trim())) throw usage(spec, `argument ${o.name}: invalid int value: '${v}'`);
        v = parseInt(v, 10);
      }
      res[key(o.name)] = v;
      continue;
    }
    pos.push(a);
  }
  const ps = spec.positionals || [];
  let k = 0;
  for (let j = 0; j < ps.length; j++) {
    const p = ps[j];
    const remainingRequired = ps.slice(j + 1).filter((x) => !x.nargs || x.nargs === "+").length;
    if (p.nargs === "+" || p.nargs === "*") {
      const take = Math.max(0, pos.length - k - remainingRequired);
      if (p.nargs === "+" && take < 1) throw usage(spec, `the following arguments are required: ${p.name}`);
      res[p.name] = pos.slice(k, k + take);
      k += take;
    } else if (p.nargs === "?") {
      res[p.name] = k < pos.length - remainingRequired ? pos[k++] : (p.default ?? null);
    } else {
      if (k >= pos.length) throw usage(spec, `the following arguments are required: ${p.name}`);
      res[p.name] = pos[k++];
    }
  }
  if (k < pos.length) throw usage(spec, `unrecognized arguments: ${pos.slice(k).join(" ")}`);
  for (const o of opts) {
    if (o.required && res[key(o.name)] === null) throw usage(spec, `the following arguments are required: ${o.name}`);
  }
  return res;
}

const key = (name) => name.replace(/^-+/, "").replace(/-/g, "_");

function usageLine(spec) {
  const bits = [`usage: ${spec.prog}`];
  for (const o of spec.options || []) {
    const n = o.alias || o.name;
    const s = o.flag ? n : `${n} ${key(o.name).toUpperCase()}`;
    bits.push(o.required ? s : `[${s}]`);
  }
  for (const p of spec.positionals || []) {
    bits.push(p.nargs === "?" ? `[${p.name}]` : p.nargs === "+" ? `${p.name} [${p.name} ...]` : p.nargs === "*" ? `[${p.name} ...]` : p.name);
  }
  return bits.join(" ");
}

function help(spec) {
  return `${usageLine(spec)}\n\n${spec.doc.trim()}\n`;
}

function usage(spec, msg) {
  return new UsageError(`${usageLine(spec)}\n${spec.prog}: error: ${msg}`);
}

export const progName = (url) => path.basename(new URL(url).pathname);

/** Run main(), turning CliError into "message" on stderr + exit code. */
export async function runMain(main) {
  // `… | head` closes the pipe early: stop quietly instead of throwing EPIPE.
  process.stdout.on("error", (e) => {
    if (e.code === "EPIPE") process.exit(process.exitCode ?? 0);
    throw e;
  });
  try {
    const code = await main(process.argv.slice(2));
    process.exitCode = code ?? 0;
  } catch (e) {
    if (e instanceof CliError) {
      process.stderr.write(e.message + "\n");
      process.exitCode = e.code;
    } else if (e && e.code === "EPIPE") {
      process.exitCode = 0;
    } else {
      throw e;
    }
  }
}

/** True when the module at `url` is the script node was started with. */
export function isMain(url) {
  if (!process.argv[1]) return false;
  try {
    const a = realpathSync.native(fileURLToPath(url));
    const b = realpathSync.native(path.resolve(process.argv[1]));
    // Windows paths are case-insensitive (c:\ vs C:\, a differently-cased cd, 8.3 short names).
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}
