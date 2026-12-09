// Validate canonical roster data before any project is selected for export.
const ids = /^[a-z\d]+(?:-[a-z\d]+)*$/;
const visibility = new Set(['public', 'private']);
const lifecycle = new Set(['active', 'placeholder', 'broken_public', 'upcoming', 'archived']);
const placement = new Set(['employer_flagship', 'commercial_spotlight', 'flagship', 'rig_evidence', 'none']);
const cloudroomPlugins = ['thread-activity', 'project-palette', 'project-autosort', 'dispatch', 'quick-macros'];
const present = (value) => typeof value === 'string' && value.trim() === value && !!value;

function https(value) {
  if (!present(value)) return false;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && url.href === value && !url.username && !url.password;
}

function validRegistry(project) {
  const { registry, package: pkg, install, repo } = project;
  if (!present(pkg) || !present(install) || /[\r\n]/.test(install)) return false;
  const words = install.split(/\s+/);
  if (words.some((word) => !/^[a-z\d_@:/^=.+-]+$/i.test(word))) return false;
  if (registry === 'npm') return /^(?:@[a-z\d-]+\/)?[a-z\d][a-z\d._-]*$/.test(pkg) && (
    /^npm (?:i|install) /.test(install) && words.includes(pkg) ||
    words[0] === 'npx' && (words.includes(pkg) || words.includes('--package=' + pkg))
  );
  if (registry === 'PyPI') return /^[a-z\d][a-z\d._-]*$/i.test(pkg) &&
    /^(?:python(?:3)? -m )?pip(?:3)? install /.test(install) && words.includes(pkg);
  if (registry !== 'GitHub' || 'https://github.com/' + pkg !== repo) return false;
  if (project.id === 'cloudroom-plugins') return install.startsWith('room-cli plugin install git:' + repo + '.git@');
  return install === 'git clone ' + repo || install === 'gh repo clone ' + pkg;
}

function validEvidence(gate) {
  return gate && typeof gate === 'object' && present(gate.checkedRef) &&
    Array.isArray(gate.readmeVisuals) && gate.readmeVisuals.every(present) &&
    typeof gate.customSocialPreview?.usesCustomOpenGraphImage === 'boolean' &&
    (gate.customSocialPreview.usesCustomOpenGraphImage
      ? https(gate.customSocialPreview.openGraphImageUrl)
      : gate.customSocialPreview.openGraphImageUrl === null) &&
    (gate.demoOrLiveUrl === null || (
      present(gate.demoOrLiveUrl?.result) &&
      (gate.demoOrLiveUrl.kind === 'live' && https(gate.demoOrLiveUrl.value) ||
       gate.demoOrLiveUrl.kind === 'command' && present(gate.demoOrLiveUrl.value))
    )) &&
    typeof gate.verifiedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(gate.verifiedAt) &&
    present(gate.notes);
}

export function validatePortfolioManifest(manifest) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.projects)) throw new Error('Invalid portfolio manifest version or projects array.');
  const seenIds = new Set();
  const ranks = new Set();
  const employer = [];
  const flagships = [];
  const rigEvidence = [];
  const commercial = [];
  manifest.projects.forEach((project, index) => {
    const check = (ok, rule) => {
      if (!ok) throw new Error('Portfolio manifest entry ' + (index + 1) + ': ' + rule + '.');
    };
    check(project && typeof project.id === 'string' && ids.test(project.id) && !seenIds.has(project.id), 'missing, invalid or duplicate project ID');
    seenIds.add(project.id);
    check(visibility.has(project.visibility) && lifecycle.has(project.lifecycle) && placement.has(project.placement), 'invalid visibility, lifecycle or placement');
    for (const key of ['repo', 'liveUrl']) check(project[key] === undefined || https(project[key]), 'invalid explicit ' + key);
    if (project.placement === 'none') {
      check(project.rank === null, 'unplaced project must have a null rank');
      return;
    }
    check(project.visibility === 'public', 'placed project must be public');
    check(Number.isSafeInteger(project.rank) && project.rank > 0 && !ranks.has(project.rank), 'invalid or duplicate placement rank');
    ranks.add(project.rank);
    check(present(project.releaseRef), 'missing release reference');
    if (project.placement === 'employer_flagship') {
      check(project.id === 'concord2-terminal' && project.lifecycle === 'active' &&
        project.registry === 'Mendix Marketplace' && project.liveUrl === 'https://marketplace.mendix.com/link/component/' + project.package &&
        /^\d+$/.test(project.package || '') && present(project.coBuilder), 'invalid employer product');
      employer.push(project);
      return;
    }
    if (project.placement === 'commercial_spotlight') {
      // A live commercial product: public showcase, private source. Its only public link is the live site.
      check(project.lifecycle === 'active' && project.repo === undefined && https(project.liveUrl) && present(project.client) &&
        project.license === undefined && project.install === undefined, 'invalid commercial product');
      commercial.push(project);
      return;
    }
    check(project.placement === 'flagship' ? project.lifecycle === 'active' : ['active', 'placeholder'].includes(project.lifecycle), 'ineligible lifecycle for placement');
    check(project.license === 'MIT' && project.repo === 'https://github.com/jordnlvr/' + project.id && validRegistry(project), 'invalid MIT license, repo, registry or install command');
    if (project.registry !== 'GitHub') check(/^v?\d+\.\d+\.\d+(?:[-+.][a-z\d.+-]+)?$/i.test(project.releaseRef), 'registry release reference must be a version');
    check(validEvidence(project.showcaseGate), 'missing or invalid showcase receipt');
    if (project.id === 'cloudroom-plugins') {
      check(project.registry === 'GitHub' && Array.isArray(project.plugins) && project.plugins.length === cloudroomPlugins.length &&
        cloudroomPlugins.every((slug) => project.plugins.includes(slug)), 'cloudroom-plugins must list the exact five public plugin slugs');
    }
    (project.placement === 'flagship' ? flagships : rigEvidence).push(project);
  });
  if (employer.length !== 1 || flagships.length < 1 || flagships.length > 6) {
    throw new Error('Portfolio manifest requires one employer flagship and 1 to 6 public MIT flagships.');
  }
  const byRank = (a, b) => a.rank - b.rank;
  return { employer: employer[0], commercial: commercial.sort(byRank), flagships: flagships.sort(byRank), rigEvidence: rigEvidence.sort(byRank) };
}
