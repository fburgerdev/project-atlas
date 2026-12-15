export function migrateCauses(tree) {
  const life = tree.nodes.find(n => n.type === 'horizon-50000');
  const vision = tree.nodes.find(n => n.type === 'horizon-40000');
  if (!life || !vision || tree.causeSystemVersion) return false;
  // This personal decision belongs to Florian's imported GTD workspace.
  if (!tree.nodes.some(n => n.type === 'area' && n.title === 'KStW') ||
      life.details?.ref !== '50,000 ft Life') return false;
  const seeds = [
    ['animal-welfare', 'Animal welfare', 'Build trusted advocacy relationships and pursue institutional change beyond KStW.'],
    ['climate-change', 'Climate change', ''],
    ['ai-safety', 'AI safety', ''],
  ];
  const ids = seeds.map(([slug]) => 'cause-' + slug);
  if (tree.nodes.some(n => ids.includes(n.id) || n.type === 'cause'))
    throw Error('Review existing causes before initializing the cause system');
  (life.details ??= {}).causeOrder = ids.slice(0, 2);
  life.details.unrankedCauses = ids.slice(2);
  for (const [i, [, title, text]] of seeds.entries()) {
    tree.nodes.push({id:ids[i], parent:vision.id, title, type:'cause', state:'active', details:{vision:text}});
  }
  tree.causeSystemVersion = 1;
  return true;
}
