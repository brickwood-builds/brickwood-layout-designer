import { expect, test, type Page } from '@playwright/test';

// The app's (new) interface at ./ — same layouts as the classic version (classic.html).
type Hook = { state(): { project: { name: string; modules: { id: string; label: string; x: number; y: number; width: number }[]; objects: { name: string }[] }; selection: string[] }; toPage(x: number, y: number): { x: number; y: number } };
const st = (page: Page) => page.evaluate(() => (window as unknown as { __brickwoodEditor: Hook }).__brickwoodEditor.state());
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => (window as unknown as { __brickwoodEditor: Hook }).__brickwoodEditor.toPage(x, y), [x, y] as const);
const ready = (page: Page) => page.waitForFunction(() => (window as unknown as { __brickwoodEditor?: unknown }).__brickwoodEditor);

test('add a plate from the library, change it in Details; the classic version shows the same layout', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);

  // Library: pick a 16×16 plate, click the table.
  await page.getByRole('button', { name: /^16×16/ }).click();
  const q = await at(page, 40, 40);
  await page.mouse.click(q.x, q.y);
  await page.keyboard.press('Escape');
  let s = await st(page);
  expect(s.project.modules).toHaveLength(1);
  const plate = s.project.modules[0]!;

  // Just placed: the floating bar shows for a moment, then gets out of the way.
  const bar = page.getByRole('toolbar', { name: 'Selection' });
  await expect(bar).toBeVisible();
  await expect(bar).toBeHidden({ timeout: 5000 });
  expect((await st(page)).selection).toEqual([plate.id]);
  // Clicking the plate brings it back; Details changes its width.
  const c = await at(page, plate.x + 8, plate.y + 8);
  await page.mouse.click(c.x, c.y);
  await expect(bar).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(bar).toBeVisible(); // stays when you picked it yourself
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Width').fill('32');
  await page.getByLabel('Width').press('Enter');
  s = await st(page);
  expect(s.project.modules[0]!.width).toBe(32);
  await expect(page.getByRole('button', { name: 'All good' })).toBeVisible();
  await expect(page.locator('.nx-saved.saved')).toBeVisible();

  // Same layout in the classic version.
  await page.goto('/classic.html');
  await page.getByRole('article', { name: 'Development', exact: true }).getByRole('button', { name: 'Open', exact: true }).click();
  await ready(page);
  expect((await st(page)).project.modules.find((m) => m.id === plate.id)).toMatchObject({ width: 32 });
});

test('the old trial address leads to the app, keeping a layout link', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  const hash = await page.evaluate(() => window.location.hash);
  await page.goto(`/next.html${hash}`);
  await page.waitForURL((u) => !u.pathname.endsWith('next.html'));
  await ready(page);
  expect((await st(page)).project.name).toBe('Development');
});

test('Plan menu, print page and the classic link are there', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Brickwood Adventure Park' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Plan' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Choose tools/ })).toBeVisible();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('link', { name: /Open in the classic version/ })).toHaveAttribute('href', /classic\.html#\/project\//);
  await page.getByRole('button', { name: /Print, PDF and pictures/ }).click();
  await expect(page).toHaveURL(/\/print$/);
});

test('right-click menu, and the Draw card paints with a quick pick', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Brickwood Adventure Park' }).click();
  await ready(page);
  const before = (await st(page)).project.modules.length;
  const c05 = (await st(page)).project.modules.find((m) => m.label === 'C-05')!;
  const q = await at(page, c05.x + 16, c05.y + 16);
  await page.mouse.click(q.x, q.y, { button: 'right' });
  await expect(page.getByRole('menu', { name: 'Actions' })).toBeVisible();
  expect((await st(page)).selection).toEqual([c05.id]);
  await page.getByRole('menuitem', { name: /Duplicate/ }).click();
  expect((await st(page)).project.modules).toHaveLength(before + 1);
  await expect(page.getByRole('menu', { name: 'Actions' })).toHaveCount(0);

  // Draw: the card's quick pick, then a stroke below the table on the left (clear of the card).
  await page.getByRole('button', { name: 'Draw pieces, e.g. a walkway (B)' }).click();
  const card = page.getByRole('complementary', { name: 'Draw' });
  await card.getByRole('button', { name: 'Plate 1×2', exact: true }).click();
  await card.getByRole('group', { name: 'Width (studs)' }).getByRole('button', { name: '1', exact: true }).click();
  const a = await at(page, 60, 150.5);
  const b = await at(page, 90, 150.5);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  expect((await st(page)).project.objects.filter((o) => o.name === 'Plate 1×2').length).toBeGreaterThan(10);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('the app opens offline after the first visit (the iPad at a show)', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.ready).active);
  await page.reload(); // now under the offline worker
  await expect(page.getByRole('heading', { name: 'Your layouts' })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your layouts' })).toBeVisible();
  await context.setOffline(false);
});

test('projects screen: duplicate, save as a file, archive and show archived', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'More for Development' }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(page.getByRole('status')).toContainText('Duplicated “Development”');
  await expect(page.getByRole('button', { name: /^Open Development \(copy\)/ })).toBeVisible();

  await page.getByRole('button', { name: 'More for Development', exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Save as a file' }).click()]);
  expect(file.suggestedFilename()).toBe('development.brickwood.json');

  await page.getByRole('button', { name: /^More for Development \(copy\)/ }).click();
  await page.getByRole('menuitem', { name: /Archive/ }).click();
  await expect(page.getByRole('button', { name: /^Open Development \(copy\)/ })).toHaveCount(0);
  await page.getByLabel('Show archived layouts').check();
  await expect(page.getByRole('button', { name: /^Open Development \(copy\)/ })).toBeVisible();
});

test('add a shelf level from the Table dialog; the level picker appears and switches', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /Table shape and size/ }).click();
  await page.getByRole('button', { name: 'Add a level…' }).click();
  await page.getByRole('dialog', { name: 'Add level' }).getByRole('button', { name: 'Add level' }).click();
  await expect(page.getByLabel('Level')).toBeVisible();
  const levels = await page.getByLabel('Level').locator('option').allTextContents();
  expect(levels.length).toBe(2);
});

test('help opens on the topic for what you are doing, and searches', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Help' }).click();
  const help = page.getByRole('dialog', { name: 'Help' });
  await expect(help.getByRole('heading', { name: 'Quick start' })).toBeVisible();
  await help.getByLabel('Search help').fill('joins');
  await expect(help.getByRole('button', { name: /The table/ })).toBeVisible();
  await help.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'Draw pieces, e.g. a walkway (B)' }).click();
  await page.keyboard.press('?');
  await expect(help.getByRole('heading', { name: /Drawing walkways/ })).toBeVisible();
  // The planning tools' topics point to the Plan menu.
  await help.getByRole('button', { name: 'Versions', exact: true }).click();
  await expect(help.getByText(/Plan → Choose tools/).first()).toBeVisible();
});

test('a new small item can be round, and Details can change it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.getByRole('tab', { name: 'Items' }).click();
  await page.getByRole('button', { name: /New item/ }).click();
  const sheet = page.getByRole('form', { name: 'New item' });
  await sheet.getByLabel('Name').fill('Fountain');
  await sheet.getByLabel(/Round/).check();
  await sheet.getByRole('button', { name: 'Add' }).click();
  type R = { project: { objects: { name: string; round?: boolean }[] } };
  const fountain = async () => ((await st(page)) as unknown as R).project.objects.find((o) => o.name === 'Fountain');
  await expect.poll(async () => (await fountain())?.round).toBe(true);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Round', { exact: true }).uncheck();
  await expect.poll(async () => (await fountain())?.round).toBe(false);
});

test('planning tools: switch on, open from the Plan menu, and the right-click shortcuts', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Brickwood Adventure Park' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: /Choose tools/ }).click();
  const tools = page.getByRole('dialog', { name: 'Planning tools' });
  for (const t of ['Parts & inventory', 'Physical builds', 'Packing']) await tools.getByRole('switch', { name: t }).check();
  await tools.getByRole('button', { name: 'Done' }).click();

  // Plan → Parts list: the menu closes and the list stays open.
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  const plan = page.getByRole('dialog', { name: 'Plan' });
  await expect(plan.getByRole('button', { name: /^Packing.*still to pack/ })).toBeVisible();
  await plan.getByRole('button', { name: /^Parts list/ }).click();
  await expect(plan).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Parts list' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Parts list' }).getByRole('button', { name: /Close/ }).click();

  // Right-click a module: put it in a new tote, then track it as a build.
  const c05 = (await st(page)).project.modules.find((m) => m.label === 'C-05')!;
  const q = await at(page, c05.x + 16, c05.y + 16);
  await page.mouse.click(q.x, q.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Put in a box…' }).click();
  await page.getByRole('dialog', { name: 'Put in a box' }).getByRole('button', { name: /A new tote/ }).click();
  await expect(page.getByRole('dialog', { name: /TO-001|Tote/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.click(q.x, q.y, { button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Move to another box…' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Track as a physical build' }).click();
  await expect(page.getByRole('dialog').filter({ hasText: /PB-001/ }).first()).toBeVisible();
});

test('show checklist: tick a whole column at once; Version going offers saved versions', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.getByRole('button', { name: '16×16' }).first().click();
  for (const x of [10, 40]) {
    const q = await at(page, x, 10);
    await page.mouse.click(q.x, q.y);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: /Choose tools/ }).click();
  for (const t of ['Versions', 'Shows']) await page.getByRole('switch', { name: t }).check();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('dialog', { name: 'Plan' }).getByRole('button', { name: /^Versions/ }).click();
  const v = page.getByRole('dialog', { name: 'Versions' });
  await v.getByPlaceholder(/Name, e.g./).fill('Spring show');
  await v.getByRole('button', { name: 'Save this as a version' }).click();
  await expect(v.getByText('Saved “Spring show”.')).toBeVisible();
  await v.getByRole('button', { name: /Close/ }).click();

  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('dialog', { name: 'Plan' }).getByRole('button', { name: /^Shows/ }).click();
  const shows = page.getByRole('dialog', { name: 'Shows' });
  await shows.getByPlaceholder(/Show, e.g./).fill('Club night');
  await shows.getByRole('button', { name: 'Add show' }).click();
  const rec = page.getByRole('dialog', { name: 'Club night' });
  await expect(rec.locator('#show-versions option')).toHaveAttribute('value', 'Spring show');
  await rec.getByRole('button', { name: /Tick everything as loaded/ }).click();
  const loaded = rec.getByRole('checkbox', { name: /^Loaded:/ });
  expect(await loaded.count()).toBe(2);
  for (const c of await loaded.all()) await expect(c).toBeChecked();
  await rec.getByRole('button', { name: /Untick every loaded/ }).click();
  for (const c of await loaded.all()) await expect(c).not.toBeChecked();
});

test('print page: choose what to print, and it is remembered', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Brickwood Adventure Park' }).click();
  await ready(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: /Print, PDF and pictures/ }).click();
  await expect(page.getByRole('heading', { name: 'Modules' })).toBeVisible();
  await page.getByLabel('Modules', { exact: true }).uncheck();
  await expect(page.getByRole('heading', { name: 'Modules' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Features/ })).toBeVisible();
  await page.getByLabel('Lists start on a new page').check();
  await expect(page.locator('.print-plan-page')).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel('Modules', { exact: true })).not.toBeChecked();
  await expect(page.getByRole('heading', { name: 'Modules' })).toHaveCount(0);
  // Help here is the new version's.
  await page.getByRole('button', { name: 'Help' }).click();
  await expect(page.getByRole('dialog', { name: 'Help' }).getByText(/Plan|⋯/).first()).toBeVisible();
});

test('a custom-size plate (48×48), then it stays in the library as a tile', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.getByRole('button', { name: /Custom size/ }).click();
  const sheet = page.getByRole('form', { name: 'Custom plate size' });
  await expect(sheet.getByLabel('Width (studs)')).toHaveValue('48');
  await sheet.getByRole('button', { name: 'Pick it up' }).click();
  const q = await at(page, 30, 30);
  await page.mouse.click(q.x, q.y);
  await page.keyboard.press('Escape');
  const m = (await st(page)).project.modules;
  expect(m).toHaveLength(1);
  expect(m[0]).toMatchObject({ width: 48 });
  // Its own ID, typed in Details.
  await page.mouse.click(q.x, q.y);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('ID', { exact: true }).fill('D-01');
  await page.getByLabel('ID', { exact: true }).press('Enter');
  expect((await st(page)).project.modules[0]).toMatchObject({ label: 'D-01' });
  await expect(page.getByRole('button', { name: /^48×48/ })).toBeVisible();
});

test('a kept measurement can be clicked on the plan to rename or delete it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  await page.keyboard.press('m');
  const a = await at(page, 10, 20);
  const b = await at(page, 60, 20);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: /Keep this dimension/ }).click();
  await page.keyboard.press('Escape'); // back to Select
  type D = { project: { dimensions: { id: string; label: string }[] } };
  const dims = async () => ((await st(page)) as unknown as D).project.dimensions;
  expect(await dims()).toHaveLength(1);

  // Click on the line (a quarter of the way along).
  const c = await at(page, 22, 20);
  await page.mouse.click(c.x, c.y);
  const card = page.getByRole('dialog', { name: 'Measurement' });
  await expect(card).toBeVisible();
  await card.getByLabel('Label').fill('Aisle');
  await card.getByLabel('Label').press('Enter');
  await expect.poll(async () => (await dims())[0]?.label).toBe('Aisle');
  await card.getByRole('button', { name: 'Delete measurement' }).click();
  await expect.poll(async () => (await dims()).length).toBe(0);
  await expect(card).toHaveCount(0);
  // Undo brings it back.
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await dims()).length).toBe(1);
});

test('pieces come in looking right; tree symbols on several at once; a remembered look', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  type O = { project: { objects: { id: string; name: string; catalogKey?: string; outline?: unknown[]; symbol?: string }[]; shapes: { name: string; symbol?: string }[] } };
  const objs = async () => ((await st(page)) as unknown as O).project.objects;
  const search = page.getByPlaceholder(/Search/);
  const place = async (q: string, name: RegExp, x: number, y: number) => {
    await search.fill(q);
    await page.getByRole('button', { name }).first().click();
    const p = await at(page, x, y);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  };

  // A quarter round tile is shaped; a lamp post shows as a lamp.
  await place('25269', /Quarter/, 4, 4);
  expect((await objs()).find((o) => o.catalogKey?.endsWith('25269'))?.outline?.length).toBeGreaterThan(3);
  await place('2039', /Lamp Post/, 10, 4);
  expect((await objs()).find((o) => o.catalogKey?.endsWith('2039'))?.symbol).toBe('lamp');

  // Two tree circles made from one item: select both, show them as trees.
  await search.fill('');
  await page.getByRole('tab', { name: 'Items' }).click();
  await page.getByRole('button', { name: /New item/ }).click();
  const sheet = page.getByRole('form', { name: 'New item' });
  await sheet.getByLabel('Name').fill('Big tree');
  await sheet.getByLabel('Width (studs)').fill('8');
  await sheet.getByLabel('Depth (studs)').fill('8');
  await sheet.getByLabel(/Round/).check();
  await sheet.getByRole('button', { name: 'Add' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Big tree/ }).click();
  const t2 = await at(page, 40, 20);
  await page.mouse.click(t2.x, t2.y);
  await page.keyboard.press('Escape');
  const trees = (await objs()).filter((o) => o.name === 'Big tree');
  expect(trees).toHaveLength(2);
  await page.keyboard.press('Escape');
  for (const [i, t] of trees.entries()) {
    const o = (await st(page)) as unknown as { project: { objects: { id: string; x: number; y: number; width: number }[] } };
    const it = o.project.objects.find((x) => x.id === t.id)!;
    const q = await at(page, it.x + it.width / 2, it.y + it.width / 2);
    if (i) await page.keyboard.down('Shift');
    await page.mouse.click(q.x, q.y);
    if (i) await page.keyboard.up('Shift');
  }
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Shows as').selectOption('tree');
  await expect.poll(async () => (await objs()).filter((o) => o.name === 'Big tree' && o.symbol === 'tree').length).toBe(2);
  // The item itself remembers it, so the next one is a tree too.
  expect(((await st(page)) as unknown as O).project.shapes.find((s) => s.name === 'Big tree')?.symbol).toBe('tree');
  await page.getByRole('button', { name: 'Close details' }).click();
  await page.keyboard.press('Escape');

  // Remember a look for a part: a 2×2 plate shown as a lamp, for every 3022.
  await place('3022', /^Plate 2×2/, 4, 20);
  const plate = (await objs()).find((o) => o.name === 'Plate 2×2')!;
  const pq = await at(page, 4, 20);
  await page.mouse.click(pq.x, pq.y);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByLabel('Shows as').selectOption('lamp');
  await page.getByRole('button', { name: 'Use this look for every 3022' }).click();
  await expect(page.getByText(/Every 3022 comes in like this/)).toBeVisible();
  await page.getByRole('button', { name: 'Close details' }).click();
  await page.keyboard.press('Escape');
  await place('3022', /^Plate 2×2/, 10, 20);
  expect((await objs()).find((o) => o.name === 'Plate 2×2' && o.id !== plate.id)?.symbol).toBe('lamp');
  // Forget it: the next one is plain again.
  await page.mouse.click(pq.x, pq.y);
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Forget' }).click();
  await page.getByRole('button', { name: 'Close details' }).click();
  await page.keyboard.press('Escape');
  await place('3022', /^Plate 2×2/, 16, 20);
  expect((await objs()).filter((o) => o.name === 'Plate 2×2' && !o.symbol)).toHaveLength(1);
});

test('a box drawn from empty space picks items off the table, and they move together', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop');
  await page.goto('/');
  await page.getByRole('button', { name: 'Open Development' }).click();
  await ready(page);
  type O = { project: { objects: { id: string; x: number; y: number }[] }; selection: string[]; view: { x: number; y: number } };
  const s = async () => (await st(page)) as unknown as O;
  const search = page.getByPlaceholder(/Search/);
  for (const [x, y] of [[20, 140], [26, 146]] as const) {
    await search.fill('3022');
    await page.getByRole('button', { name: /^Plate 2×2/ }).first().click();
    const p = await at(page, x, y);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
  const off = (await s()).project.objects.filter((o) => o.y >= 130);
  expect(off).toHaveLength(2);
  const v0 = (await s()).view;
  // Drag from empty space (off the table) around both: they're selected and the view stays put.
  const a = await at(page, 16, 136);
  const b = await at(page, 31, 151);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  expect((await s()).view).toEqual(v0);
  expect([...(await s()).selection].sort()).toEqual(off.map((o) => o.id).sort());
  // Drag one: both come along.
  const g = await at(page, 20, 140);
  const t = await at(page, 30, 140);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(t.x, t.y, { steps: 8 });
  await page.mouse.up();
  const moved = (await s()).project.objects.filter((o) => off.some((q) => q.id === o.id));
  for (const o of moved) expect(o.x - off.find((q) => q.id === o.id)!.x).toBe(10);
});
