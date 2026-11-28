// Usage: node check-groups.cjs <outDir>
// Checks group headers and the rule that binds a group's members, on the Program tab
// (SessionDocument) and the coach view (SessionDetail), against the expectations
// written by hand in gen.cjs groupFixtures():
//   - the group renders inside one ruled container: ["circuitSection","groupRule"] or
//     "groupRule" (superset) on the Program tab, "detailGroup" in the coach view;
//   - the container's first header line is exactly the expected header;
//   - every member's name is inside that container, and the numbered single before
//     the group is outside it;
//   - each expected minute window shows inside it, beside its member.
const fs = require('fs');
const dir = process.argv[2];
if (!dir) { console.error('usage: node check-groups.cjs <outDir>'); process.exit(1); }

const fixtures = JSON.parse(fs.readFileSync(dir + '/groups.json', 'utf8'));
const sections = {};
let cur = null;
for (const line of fs.readFileSync(dir + '/out-new-groups.txt', 'utf8').split('\n')) {
  const h = line.match(/^=== (.*) :: (program|coach-athlete)\.tsx/);
  if (h) { cur = h[1] + '|' + h[2]; sections[cur] = []; continue; }
  if (cur && line !== '') sections[cur].push(line);
}
const depth = l => l.match(/^ */)[0].length;
const textOf = l => { const m = l.match(/> (".*")$/); return m ? JSON.parse(m[1]) : null; };

const SCREENS = {
  program: {
    container: fx => (fx.header == null ? '<View style="groupRule">' : '<View style=["circuitSection","groupRule"]>'),
    header: '"circuitRounds"',
    name: /<Text style="exerciseName">/,
    window: w => `<Text style="emomWindow"> ${JSON.stringify(w)}`,
  },
  'coach-athlete': {
    container: () => '<View style="detailGroup">',
    header: '"detailGroupHeader"',
    name: /<Text style="detailExercise">/,
    window: null, // the coach view prints the window as the name's prefix
  },
};

let bad = 0;
for (const fx of fixtures) {
  for (const [screen, s] of Object.entries(SCREENS)) {
    const lines = sections[fx.id + '|' + screen] ?? [];
    const problems = [];
    if (lines.some(l => l.includes('THREW'))) problems.push('threw');
    const want = s.container(fx);
    const at = lines.findIndex(l => l.trim() === want);
    if (at < 0) problems.push(`no ${want}`);
    else {
      const d = depth(lines[at]);
      let end = at + 1;
      while (end < lines.length && depth(lines[end]) > d) end++;
      const inside = lines.slice(at + 1, end);
      const headers = inside.filter(l => l.includes(`<Text style=${s.header}>`)).map(textOf);
      if (fx.header == null) { if (headers.length) problems.push(`unexpected header ${JSON.stringify(headers)}`); }
      else if (headers[0] !== fx.header) problems.push(`header ${JSON.stringify(headers[0] ?? null)}, expected ${JSON.stringify(fx.header)}`);
      const names = inside.filter(l => s.name.test(l)).map(textOf);
      for (const n of fx.members) if (!names.some(t => t != null && t.endsWith(n))) problems.push(`member ${JSON.stringify(n)} not inside the group`);
      if (names.some(t => t != null && t.endsWith('Back Squat'))) problems.push('the single before the group is inside it');
      fx.windows.forEach((w, i) => {
        const ok = s.window ? inside.some(l => l.trim() === s.window(w))
          : names.some(t => t === `${w} ${fx.members[i]}`);
        if (!ok) problems.push(`window ${JSON.stringify(w)} not shown for ${JSON.stringify(fx.members[i])}`);
      });
    }
    if (problems.length) bad++;
    console.log(`${problems.length ? 'BAD' : 'OK '} ${fx.id} :: ${screen}${problems.length ? '\n      ' + problems.join('\n      ') : ''}`);
  }
}
console.log(bad ? `${bad} GROUP MISMATCHES` : `ALL ${fixtures.length} GROUP FIXTURES MATCH ON 2 SCREENS`);
process.exit(bad ? 1 : 0);
