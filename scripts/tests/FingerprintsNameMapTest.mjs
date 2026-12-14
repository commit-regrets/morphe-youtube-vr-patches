// scripts/tests/FingerprintsNameMapTest.mjs
// Guards docs/FINGERPRINTS.md's per-version name maps against the failure measured twice on
// 2026-12-07: when a new version column was added, the previous-version column was populated
// from the row above (the older map's left column) instead of the previous map's right column,
// silently claiming "unchanged" for classes that had been renamed. The patches never read these
// names, so the bundle applied cleanly and only review caught it. These checks make both
// failure instances fail a test instead.
//
//   Chain invariant -- for hooks present in two consecutive maps, map N's left cell must equal
//   map N-1's right cell ("unchanged" resolved through). Covers every bare-class row, including
//   the settings stacks and rewrite-only hooks that no roles file records.
//   Roles invariant -- every obfuscated app-side class in the newest supported version's
//   tools/dexaudit/roles/<version>.json must appear in the newest map's right column. Catches a
//   map that forgets a renamed hooked class entirely.
//
// Run: node scripts/tests/FingerprintsNameMapTest.mjs
// Registered in build.yml next to UpstreamCheckTest.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FINGERPRINTS = path.join(REPO_ROOT, 'docs', 'FINGERPRINTS.md');
const ROLES_DIR = path.join(REPO_ROOT, 'tools', 'dexaudit', 'roles');

// Site classes that live outside the obfuscated app namespace and are deliberately absent from
// the name maps (framework / library types R8 keeps, and the unobfuscated media interfaces).
const NON_APP_SITE_PREFIXES = [
  'Lcom/google/android/apps/youtube/vr/',
  'Lcom/google/android/libraries/youtube/media/interfaces/',
  'Lorg/chromium/',
  'Landroidx/',
];

let failures = 0;

function check(what, ok) {
  if (!ok) {
    failures++;
  }
  console.log((ok ? '  ok   ' : '  FAIL ') + what);
}

/** A bare class cell: `Lcfv;` or `PlatypusEnablingManager;` -- no field/method refs, no ids. */
function bareClass(cell) {
  const value = cell.trim().replace(/\*\*/g, '');
  if (!/^`?L?[A-Za-z0-9_$/]+;`?$/.test(value)) {
    return null;
  }
  return value.replace(/`/g, '');
}

/**
 * The class a right-hand cell claims for this version: the cell itself, or -- for
 * "**unchanged**" -- the row's left cell resolved recursively (unchanged means "same as the
 * previous version", so the left cell IS the current name).
 */
function claimedClass(row, maps, mapIndex) {
  const right = bareClass(row.right);
  if (right !== null) {
    return right;
  }
  if (!/\*\*unchanged\*\*/.test(row.right)) {
    return null;
  }
  const ownLeft = bareClass(row.left);
  if (ownLeft === null) {
    return null;
  }
  // Resolve through earlier maps: the left cell may itself have been "unchanged" there.
  for (let i = mapIndex - 1; i >= 0; i--) {
    const earlier = maps[i].rows.find(
      (candidate) => candidate.normalizedHook === row.normalizedHook && bareClass(candidate.right) !== null
    );
    if (earlier) {
      return bareClass(earlier.right);
    }
  }
  return ownLeft;
}

/**
 * The last class token of a left-hand cell, for cells like "`Lmiq;`/`Lmhq;`" that carry a chain
 * of older names: the last token is the immediately previous version's class.
 */
function previousClass(row) {
  const tokens = row.left
    .split('/')
    .map((token) => bareClass(token))
    .filter((token) => token !== null);
  return tokens.length > 0 ? tokens[tokens.length - 1] : null;
}

/**
 * The hook text up to its first parenthesis/colon/em-dash, markdown stripped: the role key.
 * Hyphens are deliberately KEPT -- "skip-ad countdown 1", "skip-Ad-button ctor" and
 * "skip-card bridge host" are distinct roles that must not collapse into one key (measured:
 * splitting on "-" paired unrelated rows across maps and produced sixteen false findings).
 */
function normalizeHook(hook) {
  return hook
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .split(/[(:—]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parse every per-version name map: a table headed `| <ver> | <ver> | hook |`. */
export function parseNameMaps(markdown) {
  const maps = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const header = /^\s*\|\s*(\d+\.\d+\.\d+)\s*\|\s*(\d+\.\d+\.\d+)\s*\|\s*hook\s*\|\s*$/.exec(lines[i]);
    if (!header) {
      continue;
    }
    const rows = [];
    for (let j = i + 2; j < lines.length; j++) {
      const line = lines[j];
      if (!/^\s*\|/.test(line)) {
        break;
      }
      if (/^\s*\|[\s-|]+\|\s*$/.test(line)) {
        continue;
      }
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      if (cells.length < 3) {
        break;
      }
      rows.push({
        left: cells[0],
        right: cells[1],
        hook: cells[2],
        normalizedHook: normalizeHook(cells[2]),
      });
    }
    maps.push({ previousVersion: header[1], version: header[2], rows });
  }
  return maps;
}

/** Chain invariant: consecutive maps must agree, per hook, on the previous version's class. */
export function chainedConsistencyFindings(maps) {
  const findings = [];
  for (let i = 1; i < maps.length; i++) {
    const earlier = maps[i - 1];
    const later = maps[i];
    if (earlier.version !== later.previousVersion) {
      continue;
    }
    const byHook = new Map(earlier.rows.map((row) => [row.normalizedHook, row]));
    for (const row of later.rows) {
      const earlierRow = byHook.get(row.normalizedHook);
      if (!earlierRow) {
        continue;
      }
      const expected = claimedClass(earlierRow, maps, i - 1);
      const got = previousClass(row);
      if (expected === null || got === null) {
        continue;
      }
      if (expected !== got) {
        findings.push(
          `${later.version} map, hook "${row.normalizedHook}": left column says \`${got}\` ` +
            `but the ${earlier.version} map's right column resolved to \`${expected}\` -- a ` +
            `column copied from the wrong map, or a stale name`
        );
      }
    }
  }
  return findings;
}

/** Roles invariant: the newest version's app-side role classes must be in that map's right column. */
export function rolesAgreementFindings(maps, rolesByVersion) {
  const findings = [];
  const newest = maps[maps.length - 1];
  const roles = rolesByVersion[newest.version];
  if (!roles) {
    return findings;
  }
  const rightColumn = new Set();
  for (const row of newest.rows) {
    const cls = bareClass(row.right);
    if (cls !== null) {
      rightColumn.add(cls);
    }
  }
  for (const site of roles) {
    const cls = site.split('#')[0];
    if (NON_APP_SITE_PREFIXES.some((prefix) => cls.startsWith(prefix))) {
      continue;
    }
    if (!rightColumn.has(cls)) {
      findings.push(
        `${newest.version} roles file hooks \`${cls}\` but the ${newest.version} name map's ` +
          `right column does not name it -- a renamed hooked class is missing from the map`
      );
    }
  }
  return findings;
}

function loadRolesSiteClasses() {
  const byVersion = {};
  if (!fs.existsSync(ROLES_DIR)) {
    return byVersion;
  }
  for (const file of fs.readdirSync(ROLES_DIR).filter((name) => name.endsWith('.json'))) {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROLES_DIR, file), 'utf8'));
    byVersion[parsed.version] = parsed.sites.map((site) => site.site);
  }
  return byVersion;
}

// ---- self-test: a case this check MUST catch (the 2026-12-07 failure, in miniature) --------
const goodPair = [
  {
    previousVersion: '1.91.10',
    version: '1.92.11',
    rows: [
      { left: '`Lgac;`', right: '`Lgad;`', hook: 'live-stack fragment (`W`, `aC`, `aD`)', normalizedHook: 'live-stack fragment' },
      { left: '`Lcge;`', right: '`Lcgp;`', hook: 'the extension settings-bridge hide hook', normalizedHook: 'the extension settings-bridge hide hook' },
    ],
  },
  {
    previousVersion: '1.92.11',
    version: '1.93.10',
    rows: [
      { left: '`Lgad;`', right: '`Lfsq;`', hook: 'live-stack fragment (`W`, `aC`, `aD`)', normalizedHook: 'live-stack fragment' },
      { left: '`Lcgp;`', right: '`Lcbx;`', hook: 'the extension settings-bridge hide hook', normalizedHook: 'the extension settings-bridge hide hook' },
    ],
  },
];
check('self-test: the good pair passes the chain check', chainedConsistencyFindings(goodPair).length === 0);

// The measured bug: the new map's left column copied from the older map's left column.
const badPair = [
  goodPair[0],
  {
    previousVersion: '1.92.11',
    version: '1.93.10',
    rows: [
      { left: '`Lgac;`', right: '`Lfsq;`', hook: 'live-stack fragment (`W`, `aC`, `aD`)', normalizedHook: 'live-stack fragment' },
      { left: '`Lcge;`', right: '`Lcbx;`', hook: 'the extension settings-bridge hide hook', normalizedHook: 'the extension settings-bridge hide hook' },
    ],
  },
];
const badFindings = chainedConsistencyFindings(badPair);
check('self-test: a copied wrong-column cell fires the chain check', badFindings.length === 2);
check(
  'self-test: the finding names the map, hook, and both classes',
  badFindings.length === 2 &&
    badFindings[0].includes('1.93.10') &&
    badFindings[0].includes('Lgac;') &&
    badFindings[0].includes('Lgad;')
);

// Roles invariant self-test: a hooked class missing from the map's right column fires.
const rolesFixture = { '1.93.10': ['Lcbx;#h', 'Lzqq;#a'] };
check(
  'self-test: a hooked class absent from the right column fires the roles check',
  rolesAgreementFindings(goodPair, rolesFixture).length === 1
);
check(
  'self-test: framework site classes are exempt from the roles check',
  rolesAgreementFindings(goodPair, {
    '1.93.10': ['Lcom/google/android/apps/youtube/vr/application/YouTubeVrTikTokRoot_Application;#onCreate'],
  }).length === 0
);

// ---- the real artifacts --------------------------------------------------------------------
const maps = parseNameMaps(fs.readFileSync(FINGERPRINTS, 'utf8'));
check('parsed at least two name maps from FINGERPRINTS.md', maps.length >= 2);
check(
  `the maps chain (${maps.map((map) => `${map.previousVersion}->${map.version}`).join(', ')})`,
  maps.slice(1).every((map, index) => map.previousVersion === maps[index].version)
);

const chainFindings = chainedConsistencyFindings(maps);
for (const finding of chainFindings) {
  console.log('  FAIL ' + finding);
}
if (chainFindings.length > 0) {
  failures += chainFindings.length;
}
check('every map chain agrees with the map before it', chainFindings.length === 0);

const rolesFindings = rolesAgreementFindings(maps, loadRolesSiteClasses());
for (const finding of rolesFindings) {
  console.log('  FAIL ' + finding);
}
if (rolesFindings.length > 0) {
  failures += rolesFindings.length;
}
check('the newest map names every hooked class in the newest roles file', rolesFindings.length === 0);

console.log(
  failures === 0
    ? 'FingerprintsNameMapTest: OK (every expectation held)'
    : `FingerprintsNameMapTest: ${failures} FAILURE(S)`
);
process.exit(failures === 0 ? 0 : 1);
